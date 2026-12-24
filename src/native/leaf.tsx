import type { ComponentType } from "react";
import { bottomGap } from "../history/dom.ts";
import type { Settings } from "../options/preferences.ts";
import { canSleep, hasWideTable, isLeafSettled } from "./leaf-policy.ts";
import {
	cancelLeafHide,
	DEFERRED_HIDE_MS,
	type HideTask,
	observeLeafVisibility,
	scheduleLeafHide,
	verifyLeafHide,
} from "./leaf-visibility.ts";
import { notifySlots } from "./notify.ts";

/** One winning slot entry whose renderer can be wrapped in place. */
type Entry = {
	options?: { id?: string; key?: string; priority?: number };
	component?: ComponentType<Record<string, unknown>> | null;
};

/** Host slots needed to keep wrappers attached to the current winning entries. */
type Host = {
	slots: {
		entriesOfSlot(name: string): readonly Entry[];
		subscribe(name: string, notify: () => void): () => void;
		register<P>(options: Record<string, unknown>, view: ComponentType<P>): () => void;
	};
};

/** Preferences are read outside React so one wrapper serves every mounted session. */
type Options = {
	subscribe(listener: () => void): () => void;
	getSnapshot(): Settings;
};

/** Runtime counters kept for diagnostics and deterministic UI tests. */
export type LeafStats = Record<string, { mounts: number; unmounts: number }>;

/** One installed wrapper and the mutable renderer it replaced. */
type Installed = {
	entry: Entry;
	original: ComponentType<Record<string, unknown>>;
	wrapper: ComponentType<Record<string, unknown>>;
	key: string;
	kind: "tool" | "node";
	priority: number;
	name: string;
};

/** Constructor inputs for one generic leaf seat. */
type SeatSpec = {
	React: typeof import("react");
	stats: LeafStats;
	kind: "tool" | "node";
	key: string;
};

/** Inputs for one seat's visibility lifecycle hook. */
type LeafVisibilityOptions = {
	React: typeof import("react");
	box: React.RefObject<HTMLElement | null>;
	settled: boolean;
	setSpace: (value: number | null) => void;
	setPaint: (value: number | null) => void;
};

const TOOL_SLOT = "tool.call.toolview";
const NODE_SLOT = "conversation.chat.node";
const ASSISTANT_KEY = "assistant-step";

/** Increment a mount-generation pair only for the component's actual lifetime. */
function createMounted(
	React: typeof import("react"),
	Component: ComponentType<Record<string, unknown>>,
	stats: LeafStats,
	key: string,
) {
	return function Mounted({ props }: { props: Record<string, unknown> }) {
		React.useLayoutEffect(() => {
			let item = stats[key];
			if (!item) {
				item = { mounts: 0, unmounts: 0 };
				stats[key] = item;
			}
			item.mounts++;
			return () => {
				item.unmounts++;
			};
		}, []);
		return React.createElement(Component, props);
	};
}

/** Mount near the viewport, unmount far away, and fall back to content-visibility when live DOM is needed. */
function useLeafVisibility(options: LeafVisibilityOptions): void {
	const { React, box, settled, setSpace, setPaint } = options;
	const failures = React.useRef(0);
	const blocked = React.useRef(false);
	React.useLayoutEffect(() => {
		const element = box.current;
		if (!settled || !element) return;
		const root = element.closest<HTMLElement>("[data-conversation-scroll]");
		if (!root) return;
		let alive = true;
		const task: HideTask = {
			run() {
				const height = element.getBoundingClientRect().height;
				if (height > 0) setSpace(height);
			},
			restore() {
				setSpace(null);
			},
			fail() {
				failures.current++;
				if (failures.current >= 2) blocked.current = true;
			},
		};
		const show = () => {
			setSpace(null);
			setPaint(null);
		};
		const near = () => {
			if (!alive) return;
			cancelLeafHide(root, task);
			show();
		};
		const far = () => {
			if (!alive) return;
			if (!blocked.current && canSleep(element)) {
				const delay = bottomGap(root) <= 2 ? DEFERRED_HIDE_MS : 0;
				scheduleLeafHide(root, task, delay);
				return;
			}
			// Focused, selected, open, or repeatedly unanchorable seats stay in the DOM as a skip-paint layer.
			if (hasWideTable(element)) return;
			const height = element.getBoundingClientRect().height;
			if (height > 0) setPaint(height);
		};
		const reveal = () => {
			if (!alive || element.getClientRects().length === 0) return;
			const rect = element.getBoundingClientRect();
			const view = root.getBoundingClientRect();
			if (rect.bottom >= view.top - root.clientHeight && rect.top <= view.bottom + root.clientHeight) near();
		};
		const stop = observeLeafVisibility(root, element, { near, far, reveal });
		return () => {
			alive = false;
			stop();
			cancelLeafHide(root, task);
		};
	}, [React, box, settled, setSpace, setPaint]);
}

/** Keep WebKit's scroll anchor at the tail while the native follow mode settles. */
function useTailAnchor(
	React: typeof import("react"),
	box: React.RefObject<HTMLElement | null>,
	asleep: boolean,
): void {
	React.useLayoutEffect(() => {
		const element = box.current;
		if (!asleep || !element) return;
		const root = element.closest<HTMLElement>("[data-conversation-scroll]");
		if (!root?.querySelector("[data-chat-following-tail]")) return;
		const bottom = root.scrollHeight - root.scrollTop - root.clientHeight;
		if (bottom >= 0 && bottom <= root.clientHeight) root.scrollTop = root.scrollHeight - root.clientHeight;
	}, [React, box, asleep]);
}

/** Build one seat that preserves height while its renderer is detached. */
function createSeat(spec: SeatSpec, Component: ComponentType<Record<string, unknown>>) {
	const { React, stats, kind, key } = spec;
	const Mounted = createMounted(React, Component, stats, key);
	return function Seat(props: Record<string, unknown>) {
		const ref = React.useRef<HTMLElement | null>(null);
		const [space, setSpace] = React.useState<number | null>(null);
		const [paintHeight, setPaintHeight] = React.useState<number | null>(null);
		const settled = isLeafSettled(kind, props);
		const asleep = settled && space !== null;
		const painted = settled && paintHeight !== null && !asleep;
		useLeafVisibility({
			React,
			box: ref,
			settled,
			setSpace,
			setPaint: setPaintHeight,
		});
		useTailAnchor(React, ref, asleep);
		// The first seat in a committed hide batch validates the batch's total height drift.
		React.useLayoutEffect(() => {
			if (!asleep) return;
			const root = ref.current?.closest<HTMLElement>("[data-conversation-scroll]");
			if (root) verifyLeafHide(root);
		}, [React, asleep]);
		const id = kind === "tool" ? props.callId : (props.node as { key?: string })?.key;
		const style = asleep
			? { height: space }
			: painted
				? ({ contentVisibility: "auto", containIntrinsicSize: `auto ${paintHeight}px` } as const)
				: undefined;
		return React.createElement(
			"div",
			{
				ref,
				"data-dsh-light-leaf": kind,
				"data-dsh-light-view": key,
				"data-dsh-light-key": String(id ?? ""),
				"data-dsh-light-painted": painted ? "true" : undefined,
				style,
			},
			asleep ? null : React.createElement(Mounted, { props }),
		);
	};
}

/** Find all current toolviews and the assistant step that may be wrapped. */
function collectWanted(slots: Host["slots"]): Map<Entry, { name: string; kind: "tool" | "node" }> {
	const wanted = new Map<Entry, { name: string; kind: "tool" | "node" }>();
	for (const entry of slots.entriesOfSlot(TOOL_SLOT)) wanted.set(entry, { name: TOOL_SLOT, kind: "tool" });
	for (const entry of slots.entriesOfSlot(NODE_SLOT)) {
		if (entry.options?.key === ASSISTANT_KEY) wanted.set(entry, { name: NODE_SLOT, kind: "node" });
	}
	return wanted;
}

/** Restore wrappers whose winner was removed or replaced by another plugin. */
function removeStale(
	installed: Map<Entry, Installed>,
	wanted: Map<Entry, { name: string; kind: "tool" | "node" }>,
	slots: Host["slots"],
): void {
	for (const [entry, target] of installed) {
		if (wanted.has(entry) && entry.component === target.wrapper) continue;
		if (entry.component === target.wrapper) entry.component = target.original;
		installed.delete(entry);
		notifySlots(slots, target.name, target.key, target.priority);
	}
}

/** Wrap each newly visible winner while preserving its original entry contract. */
function addMissing(
	installed: Map<Entry, Installed>,
	wanted: Map<Entry, { name: string; kind: "tool" | "node" }>,
	spec: Pick<SeatSpec, "React" | "stats">,
	slots: Host["slots"],
): void {
	for (const [entry, { name, kind }] of wanted) {
		if (installed.has(entry)) continue;
		const original = entry.component;
		const key = entry.options?.key;
		if (!original || key === undefined) continue;
		const wrapper = createSeat({ ...spec, kind, key }, original) as ComponentType<Record<string, unknown>>;
		const priority = entry.options?.priority ?? 0;
		entry.component = wrapper;
		installed.set(entry, { entry, original, wrapper, key, kind, priority, name });
		notifySlots(slots, name, key, priority);
	}
}

/** Keep every generic tool view and assistant step wrapped while enabled. */
export function installNativeLeaves(
	ctx: Host,
	React: typeof import("react"),
	options: Options,
	stats: LeafStats = {},
): () => void {
	const installed = new Map<Entry, Installed>();
	let updating = false;
	const restoreAll = () => {
		updating = true;
		try {
			for (const target of installed.values()) {
				if (target.entry.component === target.wrapper) target.entry.component = target.original;
				notifySlots(ctx.slots, target.name, target.key, target.priority);
			}
			installed.clear();
		} finally {
			updating = false;
		}
	};
	const reconcile = () => {
		if (updating) return;
		if (!options.getSnapshot().offscreen) {
			restoreAll();
			return;
		}
		updating = true;
		try {
			const wanted = collectWanted(ctx.slots);
			removeStale(installed, wanted, ctx.slots);
			addMissing(installed, wanted, { React, stats }, ctx.slots);
		} finally {
			updating = false;
		}
	};
	const stops = [
		ctx.slots.subscribe(TOOL_SLOT, reconcile),
		ctx.slots.subscribe(NODE_SLOT, reconcile),
		options.subscribe(reconcile),
	];
	reconcile();
	return () => {
		for (const stop of stops) stop();
		restoreAll();
	};
}
