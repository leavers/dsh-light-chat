import { strict as assert } from "node:assert";
import { test } from "node:test";
import { restoreAnchor, visibleAnchor } from "../src/history/dom.ts";

type FakeFlow = {
	key: string;
	turn: number;
	top: number;
	bottom: number;
};

function flowElement(flow: FakeFlow): Element {
	return {
		getAttribute(name: string) {
			if (name === "data-chat-flow-key") return flow.key;
			if (name === "data-chat-turn") return String(flow.turn);
			return null;
		},
		getBoundingClientRect() {
			return { top: flow.top, bottom: flow.bottom } as DOMRect;
		},
	} as unknown as Element;
}

function fakeRoot(getFlows: () => FakeFlow[], scrollTop = 0) {
	return {
		scrollTop,
		scrollHeight: 200,
		clientHeight: 100,
		getBoundingClientRect() {
			return { top: 0, bottom: 100 } as DOMRect;
		},
		querySelectorAll() {
			return getFlows().map(flowElement);
		},
	} as unknown as HTMLElement;
}

function fakeDocument(root: HTMLElement): Document {
	return { querySelector: () => root } as unknown as Document;
}

test("visible anchors use the stable flow key rather than a turn number", () => {
	const root = fakeRoot(() => [
		{ key: "turn-1-a", turn: 1, top: 10, bottom: 50 },
		{ key: "turn-1-b", turn: 1, top: 60, bottom: 90 },
	]);
	assert.deepEqual(visibleAnchor(root, "top"), { key: "turn-1-a", turn: 1, top: 10 });
	assert.deepEqual(visibleAnchor(root, "bottom"), { key: "turn-1-b", turn: 1, top: 60 });
});

test("anchor restoration waits for the replacement window before correcting", async () => {
	let flows: FakeFlow[] = [{ key: "anchor", turn: 1, top: 10, bottom: 50 }];
	const root = fakeRoot(() => flows);
	const doc = fakeDocument(root);
	const pending = restoreAnchor(doc, { key: "anchor", turn: 1, top: 10 }, { first: 2, last: 2 });
	await new Promise((done) => setTimeout(done, 0));
	assert.equal(root.scrollTop, 0);
	flows = [
		{ key: "older", turn: 2, top: 0, bottom: 40 },
		{ key: "anchor", turn: 2, top: 60, bottom: 100 },
	];
	await pending;
	assert.equal(root.scrollTop, 50);
});
