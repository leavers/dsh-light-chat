import assert from "node:assert/strict";
import { test } from "node:test";
import type { Row } from "../src/data/project.ts";
import { excerpt, indexRows, matches } from "../src/view/index.ts";

const row: Row = {
	key: "a",
	turn: 2,
	step: 3,
	text: `İ…[a]\n${"界".repeat(50000)}[A]`,
	kind: "tool",
	title: "Read",
	running: false,
};
test("Literal matches span folded text with original UTF-16 offsets", () => {
	const index = indexRows([{ ...row, key: "z", turn: 1, running: true }, row]);
	assert.equal(index.groups.length, 2);
	assert.deepEqual([...index.pinned], ["z"]);
	const hits = matches(index, "[a]");
	assert.equal(hits.length, 4);
	assert.equal(hits.at(3)?.key, "a");
	assert.equal(hits.at(3)?.offset, row.text.length - 3);
	assert.equal(matches(index, "").length, 0);
	assert.equal(excerpt(row.text, 3), "İ…[");
	assert.equal(excerpt(row.text, 0), row.text);
});
test("Ambiguous labels keep both bodies without guessing a jump", () => {
	const index = indexRows([row, { ...row, text: "other" }]);
	assert.ok(index.ambiguous);
	assert.equal(index.map.size, 2);
	assert.equal(matches(index, "other").length, 0);
});

import { available, canReturn } from "../src/view/guards.ts";

test("Error recovery is opt-in, never takes over an active session", () => {
	const idle = { running: false, openState: "open", pendingSubmissions: [], awaitingFirstTurn: false };
	assert.equal(canReturn(true, idle), true);
	assert.equal(canReturn(false, idle), false);
	assert.equal(canReturn(true, undefined), false);
	for (const change of [
		{ running: true },
		{ pendingSubmissions: [1] },
		{ awaitingFirstTurn: true },
		{ openState: "closed" },
	])
		assert.equal(canReturn(true, { ...idle, ...change }), false);
	assert.ok(available("0.3.0-rc.4", true));
	assert.ok(!available("0.3.0-rc.5", true));
	assert.ok(!available("0.3.0-rc.4", false));
});
test("Frequent terms navigate without allocating a result object per character", () => {
	const hits = matches(indexRows([row]), "界");
	assert.equal(hits.length, 50000);
	assert.equal(hits.at(49999)?.offset, 50005);
	assert.ok(!Array.isArray(hits));
});

test("oversized literal queries remain searchable and never disable the reader", () => {
	const query = "a".repeat(35000);
	assert.equal(matches(indexRows([row]), query).length, 0);
	assert.equal(matches(indexRows([{ ...row, text: `a-${query}` }]), query).at(0)?.offset, 2);
});
test("a conflicting snapshot releases all previously mounted identities until repaired", () => {
	const index = indexRows([{ ...row, text: "different" }, row]);
	assert.equal(index.map.has(row.key), false);
	assert.equal(index.map.size, 2);
	assert.equal(matches(index, "different").length, 0);
	assert.equal(matches(indexRows([row]), "界").at(0)?.key, row.key);
});
test("active searches index an unchanged body once when the conversation grows", async () => {
	const { createSearch } = await import("../src/view/index.ts");
	let reads = 0;
	const old = {
		...row,
		get text() {
			reads++;
			return "xx".repeat(30000);
		},
	};
	const search = createSearch("x");
	const a = search(indexRows([old]));
	const b = search(indexRows([old, { ...row, key: "b", text: "x" }]));
	assert.equal(a.length, 60000);
	assert.equal(b.length, 60001);
	assert.equal(b.at(59999)?.offset, 59999);
	assert.equal(b.at(60000)?.key, "b");
	assert.equal(reads, 1);
});
test("a history prepend does not increase unread counts and a missing anchor is discarded", async () => {
	const { appended } = await import("../src/view/index.ts");
	const index = indexRows(["older", "a", "b"].map((key) => ({ ...row, key })));
	assert.equal(appended(index, "b"), 0);
	assert.equal(appended(index, "a"), 1);
	assert.equal(appended(index, "missing"), 0);
});
