import { strict as assert } from "node:assert";
import { test } from "node:test";
import { containsWindow, neighborTurn, planWindow, reachesNewest, trimRecords } from "../src/history/plan.ts";

const turns = [
	{ turn: 1, seq: 10 },
	{ turn: 2, seq: 21 },
	{ turn: 3, seq: 37 },
	{ turn: 4, seq: 50 },
	{ turn: 5, seq: 70 },
];

test("a history window stays centered on the selected turn with neighboring turns", () => {
	assert.deepEqual(planWindow(turns, 3, 1), {
		fromSeq: 21,
		throughSeq: 69,
		targetSeq: 37,
		beforeTurn: 2,
		afterTurn: 4,
	});
});

test("history windows clamp at the first and newest turns", () => {
	assert.deepEqual(planWindow(turns, 1, 2), {
		fromSeq: 10,
		throughSeq: 49,
		targetSeq: 10,
		beforeTurn: 1,
		afterTurn: 3,
	});
	assert.deepEqual(planWindow(turns, 5, 2), {
		fromSeq: 37,
		throughSeq: undefined,
		targetSeq: 70,
		beforeTurn: 3,
		afterTurn: 5,
	});
});

test("history planning rejects unknown turns and trims records below the window", () => {
	assert.equal(planWindow(turns, 99, 2), undefined);
	const records = [20, 21, 36, 49].map((seq) => ({
		type: "event" as const,
		event: { seq, type: "sample", data: null },
	}));
	assert.deepEqual(
		trimRecords(records, 21).map((record) => record.event.seq),
		[21, 36, 49],
	);
});

test("neighbor lookup and newest detection follow the loaded sequence range", () => {
	assert.deepEqual(neighborTurn(turns, 37, 49, "older"), { turn: 2, seq: 21 });
	assert.deepEqual(neighborTurn(turns, 37, 49, "newer"), { turn: 4, seq: 50 });
	assert.equal(reachesNewest(turns, 70), true);
	assert.equal(reachesNewest(turns, 69), false);
});

test("a wider history window must cover the installed range, target, and every sequence", () => {
	const record = (seq: number) => ({
		type: "event" as const,
		event: { seq, type: "sample", data: null },
	});
	const base = [20, 21, 22, 23].map(record);
	assert.equal(containsWindow(base, [19, 20, 21, 22, 23, 24].map(record), 21), true);
	assert.equal(containsWindow(base, [20, 21, 22, 23, 24].map(record), 21), true);
	assert.equal(containsWindow(base, [20, 21, 22, 23].map(record), 21), true);
	assert.equal(containsWindow(base, [19, 20, 21, 23, 24].map(record), 21), false);
	assert.equal(containsWindow(base, [19, 20, 21, 22, 23, 24].map(record), 25), false);
});
