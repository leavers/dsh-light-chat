/** Turn-centered history loading and live-stream switching for the native Chat view. */

import { BoundedPageCache, type PageCache } from "./cache.ts";
import { bottomGap, frame, restoreAnchor, scrollRoot, visibleAnchor } from "./dom.ts";
import {
	adaptiveRadius,
	containsWindow,
	neighborTurn,
	planWindow,
	reachesNewest,
	turnIndexAt,
} from "./plan.ts";
import {
	type FetchedHistoryWindow,
	fetchHistoryWindow,
	type SessionLike,
	sequenceBounds,
	sessionEntries,
	sessionOutline,
} from "./session.ts";

const PAGE_LIMIT = 500;
const TURN_RADIUS = 2;
const EDGE_PX = 160;
const INPUT_WINDOW_MS = 1200;
const PREFETCH_DELAY_MS = 400;
const TURN_RADIUS_MAX = 3;
const RETAIN_BUFFER = 1;

/** The idle-scheduling subset available on a browser window or a test global. */
type IdleWindow = {
	requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
	cancelIdleCallback?: (handle: number) => void;
	setTimeout?: (callback: () => void, delay: number) => number;
	clearTimeout?: (handle: number) => void;
};

/** One fetched history window together with its pagination flag. */
type FetchedWindow = FetchedHistoryWindow;

/** The installed window and the radius that produced it. */
type InstalledWindow = { result: FetchedWindow; radius: number };

/** Type of the task passed through the controller's one-at-a-time queue. */
type Task = () => Promise<void>;

/** Installed Session methods retained for exact restoration on dispose. */
type OriginalMethods = Pick<SessionLike, "acceptEventChange" | "loadOlder" | "loadThrough">;

/**
 * Owns the browser history window of one pinned DSH Session instance.
 * Live transports stay open; only the event window and its load methods change.
 */
export class HistoryController {
	private readonly session: SessionLike;
	private readonly doc: Document;
	private readonly original: OriginalMethods;
	private readonly cache: PageCache;
	private active = false;
	private latest = true;
	private busy: Promise<void> | undefined;
	private disposed = false;
	private disabled = false;
	private degrading: Promise<void> | undefined;
	private inputUntil = 0;
	private lastTop = 0;
	private resuming = false;
	private pointerActive = false;
	private gestureGrace = 0;
	private tailCheck: ReturnType<typeof setTimeout> | undefined;
	private edgeCheck: ReturnType<typeof setTimeout> | undefined;
	private ignoreScrollUntil = 0;
	private suppressedNativePaging = false;
	private prefetchCancel: (() => void) | undefined;

	/** Mutable runtime state is reached through the concrete instance for this pinned DSH version. */
	constructor(session: SessionLike, doc: Document, cache: PageCache = new BoundedPageCache()) {
		this.session = session;
		this.doc = doc;
		this.cache = cache;
		this.original = {
			loadOlder: session.loadOlder,
			loadThrough: session.loadThrough,
			acceptEventChange: session.acceptEventChange,
		};
		session.acceptEventChange = this.acceptEventChange;
		session.loadOlder = this.loadOlder;
		session.loadThrough = this.loadThrough;
		doc.addEventListener("scroll", this.onScroll, true);
		doc.addEventListener("wheel", this.onIntent, true);
		doc.addEventListener("touchstart", this.onIntent, true);
		doc.addEventListener("touchmove", this.onIntent, true);
		doc.addEventListener("touchend", this.onRelease, true);
		doc.addEventListener("touchcancel", this.onRelease, true);
		doc.addEventListener("pointerdown", this.onIntent, true);
		doc.addEventListener("pointermove", this.onIntent, true);
		doc.addEventListener("pointerup", this.onRelease, true);
		doc.addEventListener("pointercancel", this.onRelease, true);
		doc.addEventListener("keydown", this.onIntent, true);
		doc.addEventListener("click", this.onClick, true);
	}

	/** Stop history control and restore the exact Session methods and listeners. */
	dispose(): void {
		if (this.disposed) return;
		const hadWindow = this.active;
		this.disposed = true;
		this.releaseOwnership();
		if (hadWindow && !this.disabled && this.canResync()) {
			void this.session.resync().catch(() => undefined);
		}
	}

	/** Resync only a live Session; a disposed/removed one must not reopen a network stream. */
	private canResync(): boolean {
		if (Reflect.get(this.session, "removed") === true) return false;
		const state = Reflect.get(this.session, "openState");
		if (state === undefined) return true;
		return state === "open" && Reflect.get(this.session, "events") !== undefined;
	}

	/** Verify that resync resolved only after the Session actually reopened. */
	private isOpen(): boolean {
		const state = Reflect.get(this.session, "openState");
		if (state === undefined) return true;
		return state === "open" && Reflect.get(this.session, "events") !== undefined;
	}

	/** Remove the listeners installed by this controller. */
	private removeListeners(): void {
		this.doc.removeEventListener("scroll", this.onScroll, true);
		this.doc.removeEventListener("wheel", this.onIntent, true);
		this.doc.removeEventListener("touchstart", this.onIntent, true);
		this.doc.removeEventListener("touchmove", this.onIntent, true);
		this.doc.removeEventListener("touchend", this.onRelease, true);
		this.doc.removeEventListener("touchcancel", this.onRelease, true);
		this.doc.removeEventListener("pointerdown", this.onIntent, true);
		this.doc.removeEventListener("pointermove", this.onIntent, true);
		this.doc.removeEventListener("pointerup", this.onRelease, true);
		this.doc.removeEventListener("pointercancel", this.onRelease, true);
		this.doc.removeEventListener("keydown", this.onIntent, true);
		this.doc.removeEventListener("click", this.onClick, true);
	}

	/** Clear timers and idle prefetch work owned by this controller. */
	private clearScheduled(): void {
		if (this.tailCheck !== undefined) {
			clearTimeout(this.tailCheck);
			this.tailCheck = undefined;
		}
		if (this.edgeCheck !== undefined) {
			clearTimeout(this.edgeCheck);
			this.edgeCheck = undefined;
		}
		this.prefetchCancel?.();
		this.prefetchCancel = undefined;
	}

	/** Restore only methods that are still pointing at this controller's wrappers. */
	private restoreMethods(): void {
		if (this.session.loadOlder === this.loadOlder) this.session.loadOlder = this.original.loadOlder;
		if (this.session.loadThrough === this.loadThrough) this.session.loadThrough = this.original.loadThrough;
		if (this.session.acceptEventChange === this.acceptEventChange) {
			this.session.acceptEventChange = this.original.acceptEventChange;
		}
	}

	/** Detach listeners and wrappers, then make the native history state visible again. */
	private releaseOwnership(): void {
		this.active = false;
		this.removeListeners();
		this.clearScheduled();
		this.restoreMethods();
		this.restoreNativePaging();
		// Native Chat only recognizes idle/loading/error.
		this.setStatus("idle");
	}

	/** Re-enable native history paging when this controller stops owning the Session. */
	private restoreNativePaging(): void {
		if (!this.suppressedNativePaging) return;
		this.suppressedNativePaging = false;
		Reflect.set(this.session, "hasMore", true);
		this.session.notifier?.markDirty();
	}

	/** Disable history control after a runtime failure and hand back the native methods. */
	private degrade(): Promise<void> {
		if (this.disposed) return Promise.resolve();
		if (this.disabled) return this.degrading ?? Promise.resolve();
		const hadWindow = this.active;
		this.disabled = true;
		this.releaseOwnership();
		const done = (
			hadWindow && this.canResync() ? this.session.resync().catch(() => undefined) : Promise.resolve()
		)
			.then(() => {
				if (!this.disposed && !this.isOpen()) this.setStatus("error");
			})
			.finally(() => {
				this.degrading = undefined;
			});
		this.degrading = done;
		return done;
	}

	/** Drop live changes while a detached history window is installed. */
	private readonly acceptEventChange = (change: unknown): void => {
		if (this.disposed) {
			Reflect.apply(this.original.acceptEventChange, this.session, [change]);
			return;
		}
		if (this.active) return;
		Reflect.apply(this.original.acceptEventChange, this.session, [change]);
	};

	/** Replace one paging step with a turn-centered replacement window. */
	private readonly loadOlder = (options?: unknown): Promise<void> => {
		if (this.disposed || this.disabled) return this.original.loadOlder.call(this.session, options);
		const outline = sessionOutline(this.session);
		const { first, last } = sequenceBounds(sessionEntries(this.session));
		if (outline.length === 0 || first === undefined || last === undefined) {
			return this.original.loadOlder.call(this.session, options);
		}
		const previous = neighborTurn(outline, first, last, "older");
		if (!previous) {
			this.suppressedNativePaging = true;
			Reflect.set(this.session, "hasMore", false);
			this.session.notifier?.markDirty();
			return Promise.resolve();
		}
		return this.exclusive(() => this.load(previous.turn, "older")).catch(async () => {
			await this.degrade();
			if (this.disposed || !this.isOpen()) return;
			return this.original.loadOlder.call(this.session, options);
		});
	};

	/** Replace the native jump-to-page operation with a target-centered window. */
	private readonly loadThrough = (seq: number): Promise<void> => {
		if (this.disposed || this.disabled) return this.original.loadThrough.call(this.session, seq);
		const outline = sessionOutline(this.session);
		const { first, last } = sequenceBounds(sessionEntries(this.session));
		if (outline.length === 0 || first === undefined || last === undefined) {
			return this.original.loadThrough.call(this.session, seq);
		}
		const index = turnIndexAt(outline, seq);
		if (index < 0) return this.original.loadThrough.call(this.session, seq);
		const firstIndex = turnIndexAt(outline, first);
		const lastIndex = turnIndexAt(outline, last);
		// Only turns already inside the installed window are a native no-op. A
		// newer, still-unloaded target must also get a centered replacement window.
		if (index >= firstIndex && index <= lastIndex) {
			return this.original.loadThrough.call(this.session, seq);
		}
		const turn = outline[index];
		if (!turn) return this.original.loadThrough.call(this.session, seq);
		return this.exclusive(() => this.load(turn.turn, "jump")).catch(async () => {
			await this.degrade();
			if (this.disposed || !this.isOpen()) return;
			return this.original.loadThrough.call(this.session, seq);
		});
	};

	/** Queue one window operation so concurrent scroll events cannot interleave replacements. */
	private exclusive(task: Task): Promise<void> {
		const previous = this.busy ?? Promise.resolve();
		const run = previous.catch(() => undefined).then(task);
		this.busy = run;
		run
			.finally(() => {
				if (this.busy === run) this.busy = undefined;
			})
			.catch(() => undefined);
		return run;
	}

	/** Choose the turn radius for one replacement. */
	private windowPlan(targetTurn: number, direction: "jump" | "older" | "newer"): { radius: number } {
		const outline = sessionOutline(this.session);
		const radius = adaptiveRadius(outline, targetTurn, {
			preferred: TURN_RADIUS,
			// A jump has no existing viewport anchor to preserve. Edge loads keep
			// the whole current window in addition to this target radius.
			min: direction === "jump" ? 0 : 1,
			max: TURN_RADIUS_MAX,
			budget: 450,
		});
		return { radius };
	}

	/** Install one fetched window, restore its anchor, and arm idle work. */
	private async applyWindow({
		targetTurn,
		radius,
		fetched,
		direction,
		before,
	}: {
		targetTurn: number;
		radius: number;
		fetched: FetchedWindow;
		direction: "jump" | "older" | "newer";
		before: ReturnType<typeof visibleAnchor> | undefined;
	}): Promise<void> {
		this.active = true;
		const installed = await this.installAndFill(targetTurn, radius, fetched);
		if (this.disposed || this.disabled) throw new Error("History controller is not active");
		const outline = sessionOutline(this.session);
		const { first, last } = sequenceBounds(installed.result.records);
		this.latest = last === undefined || reachesNewest(outline, last);
		this.inputUntil = 0;
		this.setStatus("idle");
		if (direction !== "jump") {
			// Scroll anchoring and the anchor correction emit scroll events of
			// their own; they must not look like a new reader gesture.
			this.ignoreScrollUntil = Date.now() + 150;
			const expected =
				first === undefined || last === undefined
					? undefined
					: {
							first: outline[turnIndexAt(outline, first)]?.turn,
							last: outline[turnIndexAt(outline, last)]?.turn,
						};
			await restoreAnchor(this.doc, before, expected);
			this.ignoreScrollUntil = Date.now() + 150;
		}
		this.scheduleTailResume();
		this.schedulePrefetch();
	}

	/** Fetch, install, and anchor one turn-centered replacement window. */
	private async load(
		targetTurn: number,
		direction: "jump" | "older" | "newer",
		anchor?: ReturnType<typeof visibleAnchor>,
	): Promise<void> {
		if (this.disposed || this.disabled) throw new Error("History controller is not active");
		const root = scrollRoot(this.doc);
		const edge = direction === "older" ? "top" : "bottom";
		const before = direction === "jump" ? undefined : (anchor ?? visibleAnchor(root ?? this.doc.body, edge));
		this.setStatus("loading");
		try {
			const outline = sessionOutline(this.session);
			const retain = this.retainWindow(outline, direction, before, root);
			const { radius } = this.windowPlan(targetTurn, direction);
			const fetched = await this.fetchWindow(targetTurn, radius, retain);
			if (this.disposed || this.disabled) throw new Error("History controller is not active");
			if (!fetched) {
				this.setStatus("idle");
				return;
			}
			await this.applyWindow({ targetTurn, radius, fetched, direction, before });
		} catch (error) {
			if (this.disposed) return;
			if (this.disabled) throw error;
			this.setStatus("error");
			throw error;
		}
	}

	/**
	 * Keep every visible turn and one buffer turn on the side being left.
	 * Retaining the entire old window would make repeated edge loads accumulate
	 * the whole session; retaining only the anchor drops content below the
	 * viewport and makes the replacement look like an immediate unmount.
	 */
	private retainWindow(
		outline: ReturnType<typeof sessionOutline>,
		direction: "jump" | "older" | "newer",
		before: ReturnType<typeof visibleAnchor> | undefined,
		root: HTMLElement | null,
	): { fromSeq: number; throughSeq?: number } | undefined {
		if (direction === "jump") return undefined;
		if (!before) {
			const current = sequenceBounds(sessionEntries(this.session));
			return current.first === undefined
				? undefined
				: {
						fromSeq: current.first,
						throughSeq:
							current.last === undefined || reachesNewest(outline, current.last) ? undefined : current.last,
					};
		}
		const anchor = planWindow(outline, before.turn, 0);
		if (!anchor) return undefined;
		const lastTurn = outline[outline.length - 1]?.turn;
		if (lastTurn === undefined) return undefined;
		if (direction === "older") {
			const far = root ? visibleAnchor(root, "bottom") : undefined;
			const throughTurn = Math.min(
				lastTurn,
				Math.max(before.turn + RETAIN_BUFFER, (far?.turn ?? before.turn) + RETAIN_BUFFER),
			);
			const newer = planWindow(outline, throughTurn, 0);
			return { fromSeq: anchor.fromSeq, throughSeq: newer?.throughSeq };
		}
		const far = root ? visibleAnchor(root, "top") : undefined;
		const fromTurn = Math.max(
			1,
			Math.min(before.turn - RETAIN_BUFFER, (far?.turn ?? before.turn) - RETAIN_BUFFER),
		);
		const older = planWindow(outline, fromTurn, 0);
		return { fromSeq: older?.fromSeq ?? anchor.fromSeq, throughSeq: anchor.throughSeq };
	}

	/** Fetch one adaptive window through the controller's page cache. */
	private fetchWindow(
		targetTurn: number,
		radius: number,
		retain?: { fromSeq: number; throughSeq?: number },
	): Promise<FetchedWindow | undefined> {
		return fetchHistoryWindow(this.session, targetTurn, {
			limit: PAGE_LIMIT,
			radius,
			cache: this.cache,
			retain,
		});
	}

	/** Install the initial window, then widen short windows until they can scroll. */
	private async installAndFill(
		targetTurn: number,
		radius: number,
		initial: FetchedWindow,
	): Promise<InstalledWindow> {
		const targetSeq = sessionOutline(this.session).find((turn) => turn.turn === targetTurn)?.seq;
		this.installWindow(initial);
		await frame();
		return this.widenShortWindow(targetTurn, { result: initial, radius }, targetSeq);
	}

	/** Replace the Session's event window while forwarding native optional metadata. */
	private installWindow(window: FetchedWindow): void {
		const install = this.session.installWindow;
		if (!install) throw new Error("session does not expose installWindow");
		// Native paging accumulates history. The controller owns turn windows, so
		// keep the native history flag quiet while a detached window is installed.
		this.suppressedNativePaging = true;
		install.call(this.session, window.records, false, window.projections, window.assistantStream);
	}

	/** Grow a window too short to scroll, but only with a verified superset. */
	private async widenShortWindow(
		targetTurn: number,
		installed: InstalledWindow,
		targetSeq: number | undefined,
	): Promise<InstalledWindow> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const root = scrollRoot(this.doc);
			if (this.disposed || this.disabled || !root || root.clientHeight <= 0) break;
			if (root.scrollHeight >= root.clientHeight * 1.5) break;
			const wider = installed.radius + 1;
			if (wider > TURN_RADIUS_MAX) break;
			const current = sequenceBounds(sessionEntries(this.session));
			const outline = sessionOutline(this.session);
			const retain =
				current.first === undefined
					? undefined
					: {
							fromSeq: current.first,
							throughSeq:
								current.last === undefined || reachesNewest(outline, current.last) ? undefined : current.last,
						};
			const expanded = await this.fetchWindow(targetTurn, wider, retain);
			if (this.disposed || this.disabled) break;
			if (!expanded || !containsWindow(installed.result.records, expanded.records, targetSeq)) break;
			if (expanded.records.length <= installed.result.records.length) break;
			this.installWindow(expanded);
			installed = { result: expanded, radius: wider };
			await frame();
		}
		return installed;
	}

	/** Warm the neighboring turn windows into the bounded page cache while idle. */
	private schedulePrefetch(): void {
		this.prefetchCancel?.();
		const view = (this.doc.defaultView ?? globalThis) as unknown as IdleWindow;
		let cancelled = false;
		const run = () => {
			if (cancelled) return;
			this.prefetchCancel = undefined;
			if (this.disposed || this.disabled || this.busy || this.resuming) return;
			const outline = sessionOutline(this.session);
			const { first, last } = sequenceBounds(sessionEntries(this.session));
			if (outline.length === 0 || first === undefined || last === undefined) return;
			const firstTurn = turnIndexAt(outline, first);
			const lastTurn = turnIndexAt(outline, last);
			const targets = [outline[firstTurn - 1], outline[lastTurn + 1]].filter(
				(turn): turn is NonNullable<typeof turn> => turn !== undefined,
			);
			for (const target of targets) {
				const radius = adaptiveRadius(outline, target.turn, { preferred: TURN_RADIUS, max: 3, budget: 450 });
				const slice = planWindow(outline, target.turn, radius);
				if (!slice?.throughSeq) continue;
				void this.fetchWindow(target.turn, radius).catch(() => undefined);
			}
		};
		if (view.requestIdleCallback) {
			const handle = view.requestIdleCallback(run, { timeout: 1500 });
			this.prefetchCancel = () => {
				cancelled = true;
				view.cancelIdleCallback?.(handle);
			};
			return;
		}
		const handle = (view.setTimeout ?? setTimeout)(run, PREFETCH_DELAY_MS);
		this.prefetchCancel = () => {
			cancelled = true;
			(view.clearTimeout ?? clearTimeout)(handle);
		};
	}

	/** Return to a live Session window once a newest-turn window reaches its bottom edge. */
	private scheduleTailResume(): void {
		if (this.tailCheck !== undefined) clearTimeout(this.tailCheck);
		this.tailCheck = setTimeout(() => {
			this.tailCheck = undefined;
			if (this.disposed || !this.active || this.busy || this.resuming || !this.latest) return;
			const root = scrollRoot(this.doc);
			if (!root || !root.closest("[data-phase=active]")) return;
			if (bottomGap(root) <= EDGE_PX) void this.resume();
		}, 160);
	}

	/** Queue one reconnect so it cannot interleave with a history replacement. */
	private resume(): Promise<void> {
		if (this.disposed || this.disabled || this.resuming) return Promise.resolve();
		return this.exclusive(() => this.doResume());
	}

	/** Reconnect the official live window and restore the pinned scroll container. */
	private async doResume(): Promise<void> {
		if (this.resuming || this.disposed || this.disabled) return;
		this.resuming = true;
		const hadWindow = this.active;
		this.active = false;
		this.setStatus("loading");
		try {
			await this.session.resync();
			if (this.disposed || this.disabled) return;
			if (!this.isOpen()) throw new Error("Session did not reopen");
			this.latest = true;
			// The live resync restores native hasMore. Keep automatic native
			// accumulation off; the controller will load history on upward input.
			this.suppressedNativePaging = true;
			Reflect.set(this.session, "hasMore", false);
			this.session.notifier?.markDirty();
			this.setStatus("idle");
			await frame();
			if (this.disposed || this.disabled) return;
			const root = scrollRoot(this.doc);
			if (root) root.scrollTop = root.scrollHeight - root.clientHeight;
			this.schedulePrefetch();
		} catch {
			if (!this.disposed && !this.disabled) {
				this.active = hadWindow;
				this.latest = true;
				this.setStatus("error");
			}
		} finally {
			this.resuming = false;
		}
	}

	/** Load the next turn in the direction the user reached a viewport edge. */
	private loadAtEdge(root: HTMLElement, direction: "up" | "down" | "none"): void {
		if (
			this.disposed ||
			this.disabled ||
			this.busy ||
			this.resuming ||
			!root.closest("[data-phase=active]") ||
			direction === "none" ||
			// Native Chat still owns tail-follow while this attribute is present. Its
			// 500ms reader sample clears it after an upward gesture; replacing the
			// window before that would make the native reader follow the new window's
			// tail and race the anchor restoration.
			root.hasAttribute("data-chat-following-tail")
		)
			return;
		if (Date.now() > this.inputUntil) return;
		const outline = sessionOutline(this.session);
		const { first, last } = sequenceBounds(sessionEntries(this.session));
		if (first === undefined || last === undefined) return;
		// Older loading is owned by native Chat's history check, which calls the
		// wrapped loadOlder only after the reader has left tail-follow.
		if (direction === "up") {
			if (root.scrollTop > EDGE_PX) return;
			const previous = neighborTurn(outline, first, last, "older");
			if (!previous) return;
			void this.exclusive(() => this.load(previous.turn, "older", visibleAnchor(root, "top"))).catch(() => {
				this.degrade();
			});
			return;
		}
		if (direction !== "down" || bottomGap(root) > EDGE_PX) return;
		if (!this.latest) {
			const next = neighborTurn(outline, first, last, "newer");
			if (next) {
				void this.exclusive(() => this.load(next.turn, "newer", visibleAnchor(root, "bottom"))).catch(() => {
					this.degrade();
				});
			}
			return;
		}
		if (this.active) void this.resume();
	}

	/** Follow real scroll movement and remember its direction. */
	private readonly onScroll = (event: Event): void => {
		const root = event.target;
		if (!(root instanceof HTMLElement) || !root.matches("[data-conversation-scroll]")) return;
		const top = root.scrollTop;
		const direction = top < this.lastTop ? "up" : top > this.lastTop ? "down" : "none";
		this.lastTop = top;
		if (Date.now() < this.ignoreScrollUntil) return;
		if (direction !== "none" && (this.pointerActive || Date.now() <= this.gestureGrace)) {
			this.inputUntil = Date.now() + INPUT_WINDOW_MS;
		}
		this.loadAtEdge(root, direction);
		// A detached window's bottom is not the conversation tail. Native Chat
		// otherwise treats arrival there as follow intent and scrolls the newly
		// installed window to its own floor before the anchor can be restored.
		if (direction === "down" && !this.latest && bottomGap(root) <= EDGE_PX) {
			event.stopPropagation();
		}
		// Native Chat drops its following marker after the reader's upward sample.
		// Re-check once so the first upward gesture can start history loading.
		if (direction === "up" && root.hasAttribute("data-chat-following-tail")) {
			if (this.edgeCheck !== undefined) clearTimeout(this.edgeCheck);
			this.edgeCheck = setTimeout(() => {
				this.edgeCheck = undefined;
				if (!this.disposed) this.loadAtEdge(root, "up");
			}, 550);
		}
	};

	/** Route the native return-to-bottom button to the live tail while a detached window is shown. */
	private readonly onClick = (event: MouseEvent): void => {
		if (!this.active || this.latest || this.disposed || this.disabled) return;
		const target = event.target;
		if (!(target instanceof Element)) return;
		const root = scrollRoot(this.doc);
		const button = target.closest("button");
		if (!root || !button || !root.contains(button)) return;
		if (!button.matches('button[class*="_toBottom"]')) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		void this.resume();
	};

	/** Treat user gestures as intent without letting programmatic navigation start a load. */
	private readonly onIntent = (event: Event): void => {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const inChat = target.closest("[data-phase=active]");
		const onTranscript = target.closest("[data-conversation-scroll]");
		if ((event.type === "pointerdown" || event.type === "touchstart") && !onTranscript) return;
		if (event.type === "keydown" && !onTranscript) return;
		if (event.type === "pointermove" || event.type === "touchmove") {
			if (!this.pointerActive || !inChat) return;
			this.inputUntil = Date.now() + INPUT_WINDOW_MS;
			return;
		}
		if (event.type === "pointerdown" || event.type === "touchstart") {
			this.pointerActive = true;
		}
		if (inChat) this.inputUntil = Date.now() + INPUT_WINDOW_MS;
		if (event.type === "wheel" && onTranscript instanceof HTMLElement) {
			const root = onTranscript;
			const deltaY = (event as WheelEvent).deltaY;
			if (deltaY === 0) return;
			if (deltaY > 0) requestAnimationFrame(() => this.loadAtEdge(root, "down"));
		}
	};

	/** Keep a drag or touch gesture meaningful until its momentum grace expires. */
	private readonly onRelease = (event: Event): void => {
		const target = event.target;
		this.pointerActive = false;
		if (!(target instanceof Element) || !target.closest("[data-phase=active]")) return;
		this.gestureGrace = Date.now() + INPUT_WINDOW_MS;
	};

	/** Publish a status value for debugging and UI consumers. */
	private setStatus(status: string): void {
		Reflect.set(this.session, "historyLoadStatus", status);
		this.session.notifier?.markDirty();
	}
}

/** Create and own a history controller for a Session; returns its cleanup function. */
export function createHistoryController(session: SessionLike, doc: Document): () => void {
	const controller = new HistoryController(session, doc);
	return () => controller.dispose();
}
