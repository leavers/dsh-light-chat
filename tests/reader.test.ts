import assert from "node:assert/strict";
import { test } from "node:test";
import type { Row } from "../src/data/project.ts";
import { createSearch, excerpt, indexRows, matches } from "../src/view/index.ts";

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
test("oversized case-insensitive literals keep Unicode boundaries and original offsets", () => {
	const query = `${"x".repeat(4095)}🟢kΣ[?]${"ABC".repeat(12000)}`;
	const body = `${"X".repeat(4095)}🟢Kς[?]${"abc".repeat(12000)}`;
	const prefix = "İ…🧪";
	const hits = matches(indexRows([{ ...row, text: prefix + body + body }]), query);
	assert.equal(hits.length, 2);
	assert.deepEqual(hits.at(1), { key: "a", offset: prefix.length + query.length, length: query.length });
	assert.equal(matches(indexRows([{ ...row, text: `${body.slice(0, -1)}?` }]), query).length, 0);
});
test("a conflicting snapshot releases all previously mounted identities until repaired", () => {
	const index = indexRows([{ ...row, text: "different" }, row]);
	assert.equal(index.map.has(row.key), false);
	assert.equal(index.map.size, 2);
	assert.equal(matches(index, "different").length, 0);
	assert.equal(matches(indexRows([row]), "界").at(0)?.key, row.key);
});
test("active searches index an unchanged body once when the conversation grows", async () => {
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
test("an aborted search yields before reading every row and can reuse completed work", async () => {
	const lookup = createSearch("x");
	let reads = 0;
	const rows = Array.from({ length: 2000 }, (_, i) => ({
		...row,
		key: String(i),
		get text() {
			reads++;
			return "X".repeat(5000);
		},
	}));
	const index = indexRows(rows);
	const controller = new AbortController();
	const pending = lookup.scan(index, controller.signal);
	assert.ok(reads < rows.length);
	controller.abort();
	const stopped = reads;
	assert.equal(await pending, undefined);
	assert.equal(await lookup.scan(index, controller.signal), undefined);
	assert.equal(reads, stopped);
	const hits = await lookup.scan(index, new AbortController().signal);
	assert.equal(hits?.length, 10000000);
	assert.deepEqual(hits?.at(9999999), { key: "1999", offset: 4999, length: 1 });
	assert.deepEqual(lookup(index).at(5000), { key: "1", offset: 0, length: 1 });
	assert.equal(reads, rows.length);
});
test("paged search returns the same source slices as literal Unicode matching", async () => {
	const text = `${"🟢".repeat(16383)}xΣ🙌Z${"zZ_".repeat(40000)}KkSſßẞİi`;
	for (const term of ["Σ🙌z", "z", "ZZ", "🟢", "🟢🟢🟢", "K", "S", "ß", "İ", "i", "notfound"]) {
		const expected = [...text.matchAll(new RegExp(term, "igu"))].map((m) => m.index);
		const index = indexRows([{ ...row, text }]);
		const hits = await createSearch(term).scan(index, new AbortController().signal);
		assert.equal(hits?.length, expected.length, term);
		for (let i = expected.length - 1; i >= 0; i -= 103)
			assert.deepEqual(hits?.at(i), { key: row.key, offset: expected[i], length: term.length });
		for (const bad of [-1, 1.5, Number.NaN, expected.length]) assert.equal(hits?.at(bad), undefined);
	}
});
test("a history prepend does not increase unread counts and a missing anchor is discarded", async () => {
	const { appended } = await import("../src/view/index.ts");
	const index = indexRows(["older", "a", "b"].map((key) => ({ ...row, key })));
	assert.equal(appended(index, "b"), 0);
	assert.equal(appended(index, "a"), 1);
	assert.equal(appended(index, "missing"), 0);
});

test("an interrupted search resumes inside a large immutable row while the tail changes", async (t) => {
	let now = 0;
	t.mock.method(performance, "now", () => {
		now += 6;
		return now;
	});
	const search = createSearch("needle");
	const old = { ...row, text: `${"é林π界‥ test ".repeat(40000)}needle` };
	for (let i = 0; i < 24; i++) {
		const signal = new AbortController();
		const scan = search.scan(indexRows([old, { ...row, key: "tail", text: String(i) }]), signal.signal);
		signal.abort();
		const hits = await scan;
		if (hits) {
			assert.deepEqual(hits.at(0), { key: "a", offset: 440000, length: 6 });
			return;
		}
	}
	assert.fail("No progress across publications");
});
test("a changing earlier row cannot evict an interrupted search in a later row", async (t) => {
	let now = 0;
	t.mock.method(performance, "now", () => {
		now += 3;
		return now;
	});
	const search = createSearch("needle");
	const large = { ...row, text: `${"x".repeat(131072)}needle` };
	for (let i = 0; i < 12; i++) {
		const controller = new AbortController();
		const index = indexRows([{ ...row, key: "head", text: String(i) }, large]);
		const pending = search.scan(index, controller.signal);
		controller.abort();
		const hits = await pending;
		if (!hits) continue;
		assert.deepEqual(hits.at(0), { key: "a", offset: 131072, length: 6 });
		return;
	}
	assert.fail("The earlier row replaced the unfinished search");
});
test("partial search follows a growing row, but never carries offsets through a rewrite", async (t) => {
	let now = 0;
	t.mock.method(performance, "now", () => {
		now += 6;
		return now;
	});
	const search = createSearch("needle");
	let text = `needle${"a".repeat(65526)}need`;
	for (let i = 0; i < 12; i++) {
		if (i === 1) text = `${"b".repeat(65532)}need`;
		if (i === 2) text += "le";
		if (i > 2) text += "!";
		const signal = new AbortController();
		const scan = search.scan(indexRows([{ ...row, running: true, text }]), signal.signal);
		signal.abort();
		const hits = await scan;
		if (!hits) continue;
		assert.equal(hits.length, 1);
		assert.deepEqual(hits.at(0), { key: "a", offset: 65532, length: 6 });
		return;
	}
	assert.fail("A stream of fresh snapshots starved the search");
});
test("abort releases the scheduled search immediately, even without another timer tick", async (t) => {
	let now = 0;
	t.mock.method(performance, "now", () => {
		now += 6;
		return now;
	});
	const timers = () => process.getActiveResourcesInfo().filter((k) => k === "Timeout").length;
	const before = timers();
	const controller = new AbortController();
	const task = createSearch("x").scan(indexRows([row]), controller.signal);
	assert.equal(timers(), before + 1);
	controller.abort();
	assert.equal(timers(), before);
	assert.equal(await task, undefined);
});
