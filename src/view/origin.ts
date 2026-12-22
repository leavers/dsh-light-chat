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

/** Highlighting replaces the body but leaves its pinned row in place. Record positions before that mutation. */
function address(node: Node) {
	const row = node.parentElement?.closest("[data-virtual-step]");
	if (!row) return () => (node.isConnected ? node : null);
	const path: number[] = [];
	for (let child = node; child !== row && child.parentNode; child = child.parentNode)
		path.unshift(Array.prototype.indexOf.call(child.parentNode.childNodes, child));
	const text = node.textContent;
	const href = node instanceof HTMLAnchorElement ? node.href : undefined;
	return () => {
		if (!row.isConnected) return null;
		if (row.contains(node) && !(node instanceof Text)) return node;
		let result: Node = row;
		for (const index of path) {
			if (!result.childNodes[index]) return null;
			result = result.childNodes[index];
		}
		if (result.nodeName !== node.nodeName) return null;
		// Streaming can append to the same text node or rebuild it after clearing a highlight.
		if (result instanceof Text && text !== null) {
			if (!result.data.startsWith(text)) return null;
		} else if (result.textContent !== text) return null;
		if (result instanceof HTMLAnchorElement && result.href !== href) return null;
		return result;
	};
}

/** A live range collapses when its descendants are removed, so keep both directional endpoints. */
function endpoint(node: Node, offset: number) {
	const resolve = address(node);
	return () => {
		const current = resolve();
		if (!current || offset > (current instanceof Text ? current.length : current.childNodes.length)) return;
		return { node: current, offset };
	};
}

/** Only restore a selection that belongs to the editor or this reader's transcript. */
function snapshot(node: HTMLElement | null, scroll: HTMLElement | null) {
	const selection = window.getSelection();
	if (!selection?.rangeCount || !selection.anchorNode || !selection.focusNode) return;
	const range = selection.getRangeAt(0);
	const root = scroll?.contains(range.commonAncestorContainer) ? scroll : node;
	if (!root?.contains(range.commonAncestorContainer)) return;
	const anchor = endpoint(selection.anchorNode, selection.anchorOffset);
	const focus = endpoint(selection.focusNode, selection.focusOffset);
	return { root, range, anchor, focus };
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
	return { node: node && address(node), selected, keys };
}

/** Resolve against the committed unhighlighted DOM and keep the original direction. */
function restore({ node, selected }: ReturnType<typeof capture>) {
	const target = node?.();
	if (target instanceof HTMLElement) target.focus({ preventScroll: true });
	if (!selected) return;
	const a = selected.anchor();
	const b = selected.focus();
	if (!a || !b || !selected.root.contains(a.node) || !selected.root.contains(b.node)) return;
	window.getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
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
	if (source?.keys.length && source.selected && window.getSelection()?.isCollapsed === false) {
		const complete = () => {
			if (!origin.current) release();
		};
		document.addEventListener("selectionchange", complete, { once: true });
		return () => document.removeEventListener("selectionchange", complete);
	} else release();
}
