/** Search controls in another conversation have a different toolbar. */
export function withinSearch(control: HTMLElement, target: EventTarget | null) {
	return (
		target instanceof HTMLElement &&
		target.parentElement === control.parentElement &&
		target.hasAttribute("data-virtual-find")
	);
}

/** A focused offscreen button would otherwise unmount on focusout before search receives focus. */
export function handoff(input: HTMLInputElement, preserve: (key: string) => void) {
	const view = input.closest<HTMLElement>("[data-virtual-chat]");
	/** Capture the key before the list's bubbling focusout handler releases it. */
	function leaving(event: FocusEvent) {
		if (!(event.target instanceof HTMLElement) || !withinSearch(input, event.relatedTarget)) return;
		const key = event.target.closest<HTMLElement>("[data-virtual-step]")?.dataset.key;
		if (key) preserve(key);
	}
	view?.addEventListener("focusout", leaving, true);
	return () => view?.removeEventListener("focusout", leaving, true);
}

/** Only restore a selection that belongs to the editor or this reader's transcript. */
function snapshot(node: HTMLElement | null, scroll: HTMLElement | null) {
	const selection = window.getSelection();
	if (!selection?.rangeCount) return;
	const range = selection.getRangeAt(0).cloneRange();
	const root = node?.contains(range.commonAncestorContainer) ? node : scroll;
	if (!root?.contains(range.commonAncestorContainer)) return;
	const backwards = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
	return { root, range, backwards };
}

/** Preserve every selected row, including intermediate rows without a selection endpoint. */
export function capture(control: HTMLElement, from: EventTarget | null) {
	const node = from instanceof HTMLElement && !from.closest(".vc-bar") ? from : null;
	const scroll =
		control.closest("[data-virtual-chat]")?.querySelector<HTMLElement>("[data-virtual-scroll]") ?? null;
	const selected = snapshot(node, scroll);
	const keys: string[] = [];
	for (const row of scroll?.querySelectorAll<HTMLElement>("[data-virtual-step][data-key]") ?? []) {
		if (row.dataset.key && (row.contains(node) || selected?.range.intersectsNode(row)))
			keys.push(row.dataset.key);
	}
	return { node, selected, keys };
}

/** A DOM Range is ordered, so reconstruct the anchor and focus for backward selections. */
function restore({ node, selected }: ReturnType<typeof capture>) {
	if (node?.isConnected) node.focus({ preventScroll: true });
	if (!selected) return;
	const { root, range, backwards } = selected;
	if (!root.isConnected || !root.contains(range.commonAncestorContainer)) return;
	const { startContainer, startOffset, endContainer, endOffset } = range;
	const selection = window.getSelection();
	if (backwards) selection?.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
	else selection?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
}

/** Return focus once, letting the list take ownership of the restored selection. */
export function returnFocus(
	control: HTMLElement,
	origin: { current: ReturnType<typeof capture> | null },
	release: () => void,
) {
	const source = origin.current;
	origin.current = null;
	// A focused input replaces the document selection as its value is cleared.
	if (source?.selected && !source.node) control.blur();
	if (source) restore(source);
	// The list learns about restored selections from an asynchronous selectionchange.
	if (source?.keys.length && source.selected) {
		requestAnimationFrame(() => {
			if (!origin.current) release();
		});
	} else release();
}
