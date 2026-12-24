import type { Settings } from "./preferences.ts";

/** Release one listener or scheduled task owned by this plugin. */
type Stop = () => void;
/** Host projection with a stable snapshot until the next change. */
export type Source<T> = { getSnapshot(): T; subscribe(listener: () => void): Stop };

/** Isolate the view's own timer and visibility operations. */
type Clock = {
	page: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
	now(): number;
	frame(task: () => void): Stop;
	schedule(task: () => void, delay: number): Stop;
};
/** Use monotonic time so wall-clock adjustments do not trigger protection. */
function browserClock(): Clock {
	return {
		page: document,
		now: () => performance.now(),
		frame(task) {
			const id = window.requestAnimationFrame(task);
			return () => window.cancelAnimationFrame(id);
		},
		schedule(task, delay) {
			const timer = window.setTimeout(task, delay);
			return () => window.clearTimeout(timer);
		},
	};
}

/** No session or message data enters diagnostics. */
type Status = { protectedMode: boolean; stats: string };

/** Measure timer lateness independently of the configured display delay. */
function diagnostics(clock: Clock, settings: Settings, report: (status: Status) => void) {
	const samples: number[] = [];
	let protectedMode = false;
	let streak = 0;
	let cancel: Stop | undefined;
	/** Probe only on bursts and while confirming or recovering from lag. */
	function measure() {
		if (cancel || clock.page.hidden) return;
		const deadline = clock.now() + 20;
		cancel = clock.schedule(() => {
			cancel = undefined;
			if (clock.page.hidden) return;
			const lag = Math.max(0, clock.now() - deadline);
			const qualifies = protectedMode ? lag < settings.threshold / 2 : lag >= settings.threshold;
			streak = qualifies ? streak + 1 : 0;
			if (settings.adaptive && streak >= (protectedMode ? 6 : 3)) {
				protectedMode = !protectedMode;
				streak = 0;
			}
			if (protectedMode || (settings.adaptive && streak)) measure();
			report({ protectedMode, stats: settings.hud ? latency(samples, lag) : "" });
		}, 20);
	}
	/** Break a run of samples across background timer throttling. */
	function reset() {
		cancel?.();
		cancel = undefined;
		streak = 0;
	}
	return { measure, reset };
}

/** Report the nearest-rank P95 of the last 32 timer overruns. */
function latency(samples: number[], lag: number) {
	samples.push(Math.round(lag));
	if (samples.length > 32) samples.shift();
	const ordered = [...samples].sort((a, b) => a - b);
	return `P95 +${ordered[Math.ceil(samples.length * 0.95) - 1]} ms`;
}

/** Hold a published snapshot stable across unrelated renders during batching. */
export function createStream<T>(source: Source<T>, settings: Settings, clock = browserClock()) {
	const initial = { protectedMode: false, stats: settings.hud ? "P95 …" : "" };
	let current = { snapshot: source.getSnapshot(), ...initial };
	/** A mounted hook owns one subscriber and one timer or frame for publication. */
	function subscribe(notify: () => void) {
		let cancel: Stop | undefined;
		let active = false;
		let pending = true;
		let status = initial;
		/** Share an existing batch, but keep diagnostics responsive on an idle stream. */
		function report(next: Status) {
			if (status.protectedMode === next.protectedMode && status.stats === next.stats) return;
			status = next;
			if (!cancel) ready();
		}
		const probe = settings.hud || settings.adaptive ? diagnostics(clock, settings, report) : undefined;
		/** Sample the latest projection only once per batch. */
		function publish() {
			if (!active) return;
			cancel = undefined;
			const snapshot = pending ? source.getSnapshot() : current.snapshot;
			pending = false;
			if (
				Object.is(snapshot, current.snapshot) &&
				current.protectedMode === status.protectedMode &&
				current.stats === status.stats
			)
				return;
			current = { snapshot, ...status };
			notify();
		}
		/** Hidden tabs may suspend animation frames entirely. */
		function ready() {
			if (!active) return;
			if (settings.batchMs === 0 || clock.page.hidden) publish();
			else cancel = clock.frame(publish);
		}
		/** Replace any HUD-only frame so it cannot release new data early. */
		function schedule() {
			cancel?.();
			const hidden = clock.page.hidden ? settings.hiddenMs : 0;
			const delay = Math.max(settings.batchMs, hidden);
			if (delay === 0) publish();
			else cancel = clock.schedule(ready, delay);
		}
		/** Keep the deadline fixed under continuous input to avoid starvation. */
		function enqueue() {
			if (!active) return;
			probe?.measure();
			if (pending) return;
			pending = true;
			schedule();
		}
		/** Returning to the foreground bypasses the hidden-page timer. */
		function visibility() {
			probe?.reset();
			if (status.protectedMode) probe?.measure();
			if (!cancel) return;
			if (clock.page.hidden) return schedule();
			cancel();
			publish();
		}
		const stop = source.subscribe(enqueue);
		clock.page.addEventListener("visibilitychange", visibility);
		// Read again after attaching to include synchronous notifications and
		// changes since render. The new subscription starts its own sample window.
		active = true;
		publish();
		return () => {
			active = false;
			stop();
			clock.page.removeEventListener("visibilitychange", visibility);
			cancel?.();
			probe?.reset();
		};
	}
	return { getSnapshot: () => current, subscribe };
}
