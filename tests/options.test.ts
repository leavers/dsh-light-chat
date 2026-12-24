import assert from "node:assert/strict";
import { test } from "node:test";
import { createPreferences, defaults, presets } from "../src/options/preferences.ts";
import { createStream } from "../src/options/stream.ts";

test("preferences reject stray and malformed values without losing valid local choices", () => {
	let saved = JSON.stringify({
		follow: false,
		hud: 1,
		unknown: "ignored",
		preview: "99",
		threshold: 1e9,
		batchMs: -10,
		hiddenMs: 333.9,
	});
	const storage = () => ({
		getItem: () => saved,
		setItem: (_key: string, value: string) => {
			saved = value;
		},
	});
	const prefs = createPreferences(storage);
	const current = prefs.getSnapshot();
	assert.equal(current.follow, false);
	assert.equal(current.hud, false);
	assert.equal(current.preview, 0);
	assert.equal(current.threshold, 1000);
	assert.equal(current.batchMs, 0);
	assert.equal(current.hiddenMs, 333);
	prefs.change({ hud: true, hiddenMs: 0 });
	assert.equal(saved.includes("unknown"), false);
	assert.equal(createPreferences(storage).getSnapshot().hud, true);
	assert.equal(createPreferences(storage).getSnapshot().follow, false);
	assert.equal(createPreferences(storage).getSnapshot().hiddenMs, 0);
});

test("presets compose in memory when storage is blocked and reset restores conservative defaults", () => {
	const prefs = createPreferences(() => {
		throw Error("denied");
	});
	let changes = 0;
	const stop = prefs.subscribe(() => changes++);
	prefs.change({ follow: false, autoReturn: true });
	prefs.change(presets.compact);
	prefs.change(presets.smooth);
	assert.equal(prefs.getSnapshot().inner, 1);
	assert.equal(prefs.getSnapshot().batchMs, 16);
	assert.equal(prefs.getSnapshot().follow, false);
	assert.equal(prefs.getSnapshot().autoReturn, true);
	stop();
	prefs.change(defaults);
	assert.equal(changes, 3);
	const restored = prefs.getSnapshot();
	assert.equal(restored.overscan, 1);
	assert.equal(restored.inner, 3);
	assert.equal(restored.follow, true);
	assert.equal(restored.batchMs, 33);
	assert.equal(restored.hiddenMs, 250);
	assert.equal(restored.preview, 0);
	assert.equal(restored.offscreen, true);
	assert.equal(restored.hud, false);
	assert.equal(restored.adaptive, false);
	assert.equal(restored.threshold, 60);
	assert.equal(restored.idleFold, false);
	assert.equal(restored.media, true);
	assert.equal(restored.autoReturn, false);
});

test("turning off extra optimizations preserves preload sizes, reading mode and lag threshold", () => {
	const prefs = createPreferences(() => {
		throw Error("denied");
	});
	prefs.change({
		overscan: 2,
		inner: 7,
		follow: false,
		threshold: 75,
		preview: 1000,
		hud: true,
		adaptive: true,
		idleFold: true,
		autoReturn: true,
	});
	prefs.change(presets.off);
	const state = prefs.getSnapshot();
	assert.deepEqual([state.overscan, state.inner, state.follow, state.threshold], [2, 7, false, 75]);
	assert.deepEqual([state.batchMs, state.hiddenMs, state.preview], [0, 0, 0]);
	assert.equal(
		state.offscreen || state.media || state.adaptive || state.hud || state.idleFold || state.autoReturn,
		false,
	);
});

function fixture(patch: Partial<typeof defaults> = {}) {
	const page = Object.assign(new EventTarget(), { hidden: false });
	const calls = new Set<() => void>();
	let value = 0;
	let now = 0;
	const tasks = new Map<() => void, number>();
	const frames = new Set<() => void>();
	const source = {
		getSnapshot: () => value,
		subscribe(cb: () => void) {
			calls.add(cb);
			return () => calls.delete(cb);
		},
	};
	const clock = {
		page,
		now: () => now,
		frame(task: () => void) {
			frames.add(task);
			return () => frames.delete(task);
		},
		schedule(task: () => void, delay: number) {
			tasks.set(task, now + delay);
			return () => tasks.delete(task);
		},
	};
	const stream = createStream(source, { ...defaults, ...patch }, clock);
	return {
		stream,
		tasks,
		frames,
		calls,
		paint() {
			for (const run of [...frames]) if (frames.delete(run)) run();
		},
		append() {
			value++;
			for (const wake of calls) wake();
		},
		tick(ms: number) {
			now += ms;
			for (const [run, deadline] of tasks)
				if (deadline <= now) {
					tasks.delete(run);
					run();
				}
		},
		hide(hidden: boolean) {
			page.hidden = hidden;
			page.dispatchEvent(new Event("visibilitychange"));
		},
	};
}

test("short batches deliver only the latest snapshot per foreground frame", () => {
	const f = fixture({ batchMs: 4 });
	const seen: number[] = [];
	const stop = f.stream.subscribe(() => seen.push(f.stream.getSnapshot().snapshot));
	f.append();
	f.tick(5);
	f.append();
	f.tick(5);
	f.append();
	f.tick(6);
	assert.deepEqual(seen, []);
	f.paint();
	assert.deepEqual(seen, [3]);
	f.append();
	f.tick(4);
	assert.equal(f.frames.size, 1);
	stop();
	assert.equal(f.frames.size, 0);
	assert.equal(f.tasks.size, 0);
	f.paint();
	assert.deepEqual(seen, [3]);
});

test("a burst delivers one latest snapshot, closes subscription gaps and cancels on detach", () => {
	const f = fixture();
	f.append();
	const seen: number[] = [];
	const detach = f.stream.subscribe(() => seen.push(f.stream.getSnapshot().snapshot));
	assert.equal(f.stream.getSnapshot().snapshot, 1);
	seen.length = 0;
	f.append();
	f.tick(32);
	f.append();
	assert.equal(f.stream.getSnapshot().snapshot, 1);
	assert.equal(f.tasks.size, 1);
	f.tick(1);
	f.paint();
	assert.deepEqual(seen, [3]);
	f.append();
	detach();
	assert.equal(f.tasks.size, 0);
	assert.equal(f.calls.size, 0);
	f.tick(1000);
	assert.deepEqual(seen, [3]);
});

test("hiding cancels a queued frame and flushes without frames until visible again", () => {
	const f = fixture({ batchMs: 4, hiddenMs: 250 });
	const seen: number[] = [];
	const stop = f.stream.subscribe(() => seen.push(f.stream.getSnapshot().snapshot));
	f.append();
	f.tick(4);
	assert.equal(f.frames.size, 1);
	f.hide(true);
	assert.equal(f.frames.size, 0);
	f.append();
	f.tick(249);
	assert.deepEqual(seen, []);
	f.tick(1);
	assert.deepEqual(seen, [2]);
	f.append();
	f.hide(false);
	assert.deepEqual(seen, [2, 3]);
	f.tick(250);
	f.paint();
	assert.deepEqual(seen, [2, 3]);
	stop();
});

test("only a hidden page throttles immediate updates and returning flushes the latest state", () => {
	const f = fixture({ batchMs: 0 });
	const done = f.stream.subscribe(() => {});
	f.append();
	assert.equal(f.stream.getSnapshot().snapshot, 1);
	f.hide(true);
	f.append();
	f.tick(249);
	assert.equal(f.stream.getSnapshot().snapshot, 1);
	f.tick(1);
	assert.equal(f.stream.getSnapshot().snapshot, 2);
	f.append();
	f.hide(false);
	assert.equal(f.stream.getSnapshot().snapshot, 3);
	assert.equal(f.tasks.size, 0);
	done();
	f.append();
	f.hide(true);
	f.hide(false);
	assert.equal(f.stream.getSnapshot().snapshot, 3);
	const instant = fixture({ batchMs: 0, hiddenMs: 0 });
	const stop = instant.stream.subscribe(() => {});
	instant.hide(true);
	instant.append();
	assert.equal(instant.stream.getSnapshot().snapshot, 1);
	assert.equal(instant.tasks.size, 0);
	stop();
});

test("the HUD and a ready batch notify together without releasing the next batch early", () => {
	const f = fixture({ hud: true, batchMs: 4 });
	const seen: [number, string][] = [];
	const stop = f.stream.subscribe(() => {
		const { snapshot, stats } = f.stream.getSnapshot();
		seen.push([snapshot, stats]);
	});
	f.append();
	f.tick(4);
	f.tick(16);
	f.append();
	assert.deepEqual(seen, []);
	f.paint();
	assert.deepEqual(seen, [[2, "P95 +0 ms"]]);
	f.tick(30);
	f.append();
	f.paint();
	assert.equal(f.stream.getSnapshot().snapshot, 2);
	f.tick(4);
	f.paint();
	assert.equal(f.stream.getSnapshot().snapshot, 3);
	assert.equal(f.stream.getSnapshot().stats, "P95 +10 ms");
	stop();
	assert.equal(f.tasks.size + f.frames.size, 0);
});

test("the HUD is visible before data arrives and monitoring alone never enables protection", () => {
	const f = fixture({ hud: true, batchMs: 0 });
	const stop = f.stream.subscribe(() => {});
	assert.equal(f.stream.getSnapshot().stats, "P95 …");
	assert.equal(f.tasks.size, 0);
	for (let i = 0; i < 8; i++) {
		f.append();
		f.tick(120);
	}
	assert.equal(f.stream.getSnapshot().stats, "P95 +100 ms");
	assert.equal(f.stream.getSnapshot().protectedMode, false);
	assert.equal(f.tasks.size, 0);
	stop();
});

test("only sustained visible timer lag triggers protection, with a longer recovery and optional HUD", () => {
	const f = fixture({ hud: true, adaptive: true, batchMs: 0 });
	const done = f.stream.subscribe(() => {});
	const burst = (n: number, elapsed: number) => {
		for (let i = 0; i < n; i++) {
			f.append();
			f.tick(elapsed);
		}
		return f.stream.getSnapshot().protectedMode;
	};
	f.hide(true);
	assert.equal(burst(4, 250), false);
	f.hide(false);
	assert.equal(burst(2, 90), false);
	assert.equal(burst(1, 20), false);
	assert.equal(burst(3, 90), true);
	assert.match(f.stream.getSnapshot().stats, /P95.*70 ms/);
	assert.equal(burst(6, 55), true);
	assert.equal(burst(5, 20), true);
	assert.equal(burst(1, 20), false);
	assert.equal(burst(32, 20), false);
	assert.equal(f.stream.getSnapshot().stats, "P95 +0 ms");
	f.append();
	done();
	assert.equal(f.tasks.size, 0);
});

test("protection can recover after a visibility change even when the stream becomes idle", () => {
	const f = fixture({ adaptive: true });
	const stop = f.stream.subscribe(() => {});
	f.append();
	for (let i = 0; i < 3; i++) f.tick(100);
	f.paint();
	assert.equal(f.stream.getSnapshot().protectedMode, true);
	assert.equal(f.stream.getSnapshot().stats, "");
	f.hide(true);
	assert.equal(f.tasks.size, 0);
	f.hide(false);
	for (let i = 0; i < 6; i++) f.tick(20);
	f.paint();
	assert.equal(f.stream.getSnapshot().protectedMode, false);
	assert.equal(f.tasks.size, 0);
	stop();
});

test("a detached subscription cannot restart timers or leave stale protection on remount", () => {
	const f = fixture({ adaptive: true, hud: true });
	const stop = f.stream.subscribe(() => {});
	const pending = [...f.calls][0];
	f.append();
	for (let i = 0; i < 3; i++) f.tick(100);
	f.paint();
	assert.equal(f.stream.getSnapshot().protectedMode, true);
	stop();
	pending();
	assert.equal(f.tasks.size, 0);
	const detach = f.stream.subscribe(() => {});
	assert.equal(f.stream.getSnapshot().protectedMode, false);
	assert.equal(f.stream.getSnapshot().stats, "P95 …");
	detach();
});
