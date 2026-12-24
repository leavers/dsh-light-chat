/** Pure visibility and interaction policies for native chat leaves. */

/** Kind of chat node wrapped by the leaf manager. */
export type LeafKind = "tool" | "node";

/** A focused, selected, open, editable, or media seat must keep its live DOM. */
export function canSleep(box: HTMLElement): boolean {
	const doc = box.ownerDocument;
	const selection = doc.getSelection();
	if (
		box.contains(doc.activeElement) ||
		(selection && !selection.isCollapsed && selection.containsNode(box, true))
	) {
		return false;
	}
	return !box.querySelector(
		"[aria-expanded=true],details[open],input,textarea,[contenteditable=true],video,audio,[role=dialog]",
	);
}

/** Wide tables need their intrinsic inline size; do not hide them with content-visibility. */
export function hasWideTable(box: HTMLElement): boolean {
	return box.querySelector(".md-table-wide") !== null;
}

/** Whether a tool view or assistant step has finished producing its content. */
export function isLeafSettled(kind: LeafKind, props: Record<string, unknown>): boolean {
	if (kind === "tool") return props.phase === "result";
	const status = (props.node as { data?: { status?: string } } | undefined)?.data?.status;
	return status === "settled" || status === "interrupted";
}
