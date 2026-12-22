import type { Metrics } from "./measure.ts";

/** Only direct children of the spacer belong to this list. */
function mounted(root: HTMLElement) {
	return Array.from(root.firstElementChild?.children ?? []) as HTMLElement[];
}

/** Keep the entire visible text range and active controls alive when the reader scrolls away. */
export function retained(root: HTMLElement) {
	const doc = root.ownerDocument;
	const selection = doc.getSelection();
	const keys = new Set<string>();
	for (const row of mounted(root)) {
		const selected = selection && !selection.isCollapsed && selection.containsNode(row, true);
		if (selected || row.contains(doc.activeElement)) keys.add(row.dataset.key as string);
	}
	return keys;
}

/** Read the viewport and all mounted boxes before committing a scroll correction. */
export function sample(root: HTMLElement, center?: string): Metrics {
	const rows = new Map<string, number>();
	let mark: Metrics["mark"];
	for (const row of mounted(root)) {
		const key = row.dataset.key as string;
		const box = row.getBoundingClientRect();
		rows.set(key, Math.max(1, box.height));
		if (key !== center) continue;
		const fragment = row.querySelector("[data-virtual-hit]")?.getClientRects()[0];
		if (fragment?.height) mark = { key, offset: Math.round(fragment.top - box.top + fragment.height / 2) };
	}
	return { width: root.clientWidth, height: root.clientHeight, rows, mark };
}

/** Watch only this list and its live rows, sharing a single read phase per resize batch. */
export function observe(root: HTMLElement, resize: () => void, retain: () => void, scroll: () => void) {
	const observer = new ResizeObserver(resize);
	let previous = new Set<HTMLElement>();
	observer.observe(root);
	const doc = root.ownerDocument;
	doc.addEventListener("selectionchange", retain);
	root.addEventListener("focusin", retain);
	root.addEventListener("focusout", retain);
	root.addEventListener("scroll", scroll);
	let reported: boolean | undefined;
	return {
		sync({ top, atBottom }: { top: number; atBottom: boolean }, onFollow: (atBottom: boolean) => void) {
			const current = new Set(mounted(root));
			for (const node of previous) if (!current.has(node)) observer.unobserve(node);
			for (const node of current) if (!previous.has(node)) observer.observe(node);
			previous = current;
			if (Math.abs(root.scrollTop - top) > 0.5) root.scrollTop = top;
			if (reported !== atBottom) {
				reported = atBottom;
				onFollow(atBottom);
			}
		},
		dispose() {
			observer.disconnect();
			doc.removeEventListener("selectionchange", retain);
			root.removeEventListener("focusin", retain);
			root.removeEventListener("focusout", retain);
			root.removeEventListener("scroll", scroll);
		},
	};
}
