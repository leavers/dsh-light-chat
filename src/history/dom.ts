/** DOM-scroll helpers shared by the history window controller. */

/** A visible flow node and its viewport-relative top edge. */
export type ScrollAnchor = { key: string; turn: number; top: number };

/** Turn bounds currently rendered by the transcript window. */
export type RenderedTurns = { first?: number; last?: number };

/** Wait for one animation frame, or a timeout tick in non-browser tests. */
export function nextFrame(callback: () => void): void {
	if (typeof requestAnimationFrame === "function") requestAnimationFrame(callback);
	else setTimeout(callback, 0);
}

/** Resolve after one animation frame. */
export function frame(): Promise<void> {
	return new Promise<void>((resolve) => nextFrame(resolve));
}

/** Find the active transcript scroll container. */
export function scrollRoot(doc: Document): HTMLElement | null {
	return doc.querySelector<HTMLElement>("[data-phase=active] [data-conversation-scroll]");
}

/** Pick the turn nearest the requested viewport edge. */
export function visibleAnchor(root: HTMLElement, edge: "top" | "bottom"): ScrollAnchor | undefined {
	const box = root.getBoundingClientRect();
	let chosen: Element | undefined;
	let chosenTop = 0;
	let chosenBottom = 0;
	for (const element of root.querySelectorAll("[data-chat-flow-key]")) {
		const rect = element.getBoundingClientRect();
		if (rect.bottom <= box.top || rect.top >= box.bottom) continue;
		if (edge === "top" ? !chosen || rect.top < chosenTop : !chosen || rect.bottom > chosenBottom) {
			chosen = element;
			chosenTop = rect.top;
			chosenBottom = rect.bottom;
		}
	}
	const key = chosen?.getAttribute("data-chat-flow-key");
	const turn = Number(chosen?.getAttribute("data-chat-turn"));
	return chosen && key && Number.isFinite(turn) ? { key, turn, top: chosenTop } : undefined;
}

/** Read the turn bounds currently rendered in a scroll root. */
export function renderedTurns(root: HTMLElement): RenderedTurns {
	const flows = root.querySelectorAll("[data-chat-flow-key][data-chat-turn]");
	const first = flows[0]?.getAttribute("data-chat-turn");
	const last = flows[flows.length - 1]?.getAttribute("data-chat-turn");
	return {
		first: first === null || first === undefined ? undefined : Number(first),
		last: last === null || last === undefined ? undefined : Number(last),
	};
}

/** Find the rendered flow node matching a stable anchor key. */
function findFlow(root: HTMLElement, key: string): Element | undefined {
	return [...root.querySelectorAll("[data-chat-flow-key]")].find(
		(item) => item.getAttribute("data-chat-flow-key") === key,
	);
}

/** Whether the DOM currently reflects the expected replacement window. */
function isRendered(root: HTMLElement, expected?: RenderedTurns): boolean {
	if (!expected) return true;
	const rendered = renderedTurns(root);
	return rendered.first === expected.first && rendered.last === expected.last;
}

/** Restore a previously visible turn after the rendered window changes. */
export async function restoreAnchor(
	doc: Document,
	anchor: ScrollAnchor | undefined,
	expected?: RenderedTurns,
	attempts = 24,
): Promise<void> {
	if (!anchor) return;
	for (let attempt = 0; attempt < attempts; attempt++) {
		const root = scrollRoot(doc);
		if (!root || !isRendered(root, expected)) {
			await frame();
			continue;
		}
		const element = findFlow(root, anchor.key);
		if (!element) {
			await frame();
			continue;
		}
		const delta = element.getBoundingClientRect().top - anchor.top;
		if (Math.abs(delta) > 0.5) root.scrollTop += delta;
		return;
	}
}

/** Remaining distance from the current viewport bottom to content bottom. */
export function bottomGap(root: HTMLElement): number {
	return root.scrollHeight - root.scrollTop - root.clientHeight;
}
