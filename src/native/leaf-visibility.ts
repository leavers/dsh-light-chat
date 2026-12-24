/** Shared viewport hysteresis, deferred height-preserving hides, and height reconciliation. */

/** Callbacks driven by the shared dual-band intersection observers. */
export type LeafSignals = {
	near(): void;
	far(): void;
	reveal(): void;
};

/** One deferred hide that can be rolled back after a layout-height mismatch. */
export type HideTask = {
	run(): void;
	restore(): void;
	fail(): void;
};

/** Intersection observers and leaf callbacks sharing one scroll root. */
type RootHub = {
	near: IntersectionObserver;
	far: IntersectionObserver;
	subscribers: Map<Element, LeafSignals>;
};

/** A merged set of unmount tasks awaiting its layout reconciliation. */
type HideBatch = {
	tasks: Map<HideTask, true>;
	running: Set<HideTask>;
	timer?: ReturnType<typeof setTimeout>;
	verifyTimer?: ReturnType<typeof setTimeout>;
	delay: number;
	before: number;
	checked: boolean;
};

/** Document-level observer that wakes leaves when host attributes reveal them. */
type MutationState = {
	observer: MutationObserver;
	subscribers: Map<Element, () => void>;
};

const NEAR_MARGIN = "100% 0px";
const FAR_MARGIN = "200% 0px";
const DEFERRED_HIDE_MS = 150;
const hubs = new WeakMap<HTMLElement, RootHub>();
const queues = new WeakMap<HTMLElement, HideBatch>();
const verifying = new WeakMap<HTMLElement, HideBatch>();
const mutations = new WeakMap<Document, MutationState>();

/** Run one merged hide batch and capture the pre-hide layout height. */
function runBatch(root: HTMLElement, batch: HideBatch): void {
	batch.timer = undefined;
	if (queues.get(root) === batch) queues.delete(root);
	if (verifying.has(root)) verifyLeafHide(root);
	batch.before = root.scrollHeight;
	verifying.set(root, batch);
	const tasks = [...batch.tasks.keys()];
	batch.tasks.clear();
	for (const task of tasks) batch.running.add(task);
	for (const task of tasks) task.run();
	// Layout effects normally verify in the same commit; this fallback covers seats
	// that were detached before their effect could run.
	batch.verifyTimer = setTimeout(() => {
		if (verifying.get(root) === batch) verifyLeafHide(root);
	}, 600);
}

/** Queue a hide; non-zero delay groups the native follow landing, zero batches one tick. */
export function scheduleLeafHide(root: HTMLElement, task: HideTask, delay: number): void {
	let queue = queues.get(root);
	if (!queue) {
		queue = { tasks: new Map(), running: new Set(), delay: 0, before: 0, checked: false };
		queues.set(root, queue);
	}
	queue.tasks.set(task, true);
	const wait = Math.max(0, delay);
	// Never shorten an armed hint: a zero-delay leaf must not collapse the
	// deferral that lets the native tail follow finish before hiding. A later
	// tail-sensitive leaf may extend the batch, which only delays unmounting.
	if (wait > queue.delay) {
		queue.delay = wait;
		if (queue.timer !== undefined) clearTimeout(queue.timer);
		queue.timer = undefined;
	}
	if (queue.timer === undefined) queue.timer = setTimeout(() => runBatch(root, queue), queue.delay);
}

/** Cancel a queued or in-flight hide before its seat becomes visible again. */
export function cancelLeafHide(root: HTMLElement, task: HideTask): void {
	const queue = queues.get(root);
	if (queue) {
		queue.tasks.delete(task);
		if (queue.tasks.size === 0) {
			if (queue.timer !== undefined) clearTimeout(queue.timer);
			queue.timer = undefined;
			queues.delete(root);
		}
	}
	const pending = verifying.get(root);
	if (pending) {
		pending.running.delete(task);
		if (pending.running.size === 0) {
			if (pending.verifyTimer !== undefined) clearTimeout(pending.verifyTimer);
			pending.verifyTimer = undefined;
			verifying.delete(root);
		}
	}
}

/**
 * Verify the most recent hide batch after React committed its layout effects.
 * A committed collapse (shrinkage) restores every seat in that batch. Growth
 * from live output is not evidence of a bad hide and must not trip the fallback.
 */
export function verifyLeafHide(root: HTMLElement): void {
	const batch = verifying.get(root);
	if (!batch) return;
	if (batch.verifyTimer !== undefined) {
		clearTimeout(batch.verifyTimer);
		batch.verifyTimer = undefined;
	}
	verifying.delete(root);
	if (batch.running.size === 0) return;
	const collapsed = root.scrollHeight < batch.before - 1;
	const tasks = [...batch.running];
	batch.running.clear();
	if (!collapsed) return;
	for (const task of tasks) {
		task.fail();
		task.restore();
	}
}

/** Lazily observe host attribute reveals and notify only affected leaf seats. */
function subscribeMutation(doc: Document, element: Element, callback: () => void): () => void {
	let state = mutations.get(doc);
	if (!state) {
		const subscribers = new Map<Element, () => void>();
		const observer = new MutationObserver((records) => {
			const touched = new Set<Element>();
			for (const record of records) {
				const target = record.target;
				if (!(target instanceof Element)) continue;
				const own = target.closest("[data-dsh-light-leaf]");
				if (own) touched.add(own);
				for (const descendant of target.querySelectorAll("[data-dsh-light-leaf]")) touched.add(descendant);
			}
			for (const item of touched) subscribers.get(item)?.();
		});
		observer.observe(doc.documentElement, {
			attributes: true,
			subtree: true,
			attributeFilter: ["hidden", "aria-expanded", "open"],
		});
		state = { observer, subscribers };
		mutations.set(doc, state);
	}
	const owner = state;
	owner.subscribers.set(element, callback);
	return () => {
		owner.subscribers.delete(element);
		if (owner.subscribers.size === 0) {
			owner.observer.disconnect();
			mutations.delete(doc);
		}
	};
}

/**
 * Subscribe one leaf to the two transition bands: enter the near band to mount,
 * leave the far band to unmount or fall back to content-visibility.
 */
export function observeLeafVisibility(
	root: HTMLElement,
	element: HTMLElement,
	signals: LeafSignals,
): () => void {
	let hub = hubs.get(root);
	if (!hub) {
		const subscribers = new Map<Element, LeafSignals>();
		const near = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) if (entry.isIntersecting) subscribers.get(entry.target)?.near();
			},
			{ root, rootMargin: NEAR_MARGIN },
		);
		const far = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) if (!entry.isIntersecting) subscribers.get(entry.target)?.far();
			},
			{ root, rootMargin: FAR_MARGIN },
		);
		hub = { near, far, subscribers };
		hubs.set(root, hub);
	}
	hub.subscribers.set(element, signals);
	hub.near.observe(element);
	hub.far.observe(element);
	const stopMutation = subscribeMutation(element.ownerDocument, element, signals.reveal);
	return () => {
		hub.near.unobserve(element);
		hub.far.unobserve(element);
		hub.subscribers.delete(element);
		stopMutation();
		if (hub.subscribers.size === 0) {
			hub.near.disconnect();
			hub.far.disconnect();
			hubs.delete(root);
		}
	};
}

export { DEFERRED_HIDE_MS };
