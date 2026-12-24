import { strict as assert } from "node:assert";
import { test } from "node:test";
import { BoundedPageCache } from "../src/history/cache.ts";
import type { HistoryRecord, OutlineTurn, Page } from "../src/history/plan.ts";
import { adaptiveRadius } from "../src/history/plan.ts";
import { fetchHistoryWindow, type SessionLike } from "../src/history/session.ts";

function recordsThrough(through: number): HistoryRecord[] {
	return Array.from({ length: through }, (_, index) => ({
		type: "event" as const,
		event: { seq: index + 1, type: "sample", data: null },
	}));
}

function sessionStubs(): Pick<
	SessionLike,
	"eventSource" | "loadOlder" | "loadThrough" | "consumeOlder" | "acceptEventChange" | "resync"
> {
	return {
		eventSource: { getSnapshot: () => ({ entries: [] }) },
		loadOlder: async () => undefined,
		loadThrough: async () => undefined,
		consumeOlder: () => false,
		acceptEventChange: () => undefined,
		resync: async () => undefined,
	};
}

function fakeSession(outline: OutlineTurn[], tail = 80) {
	const calls: (number | undefined)[] = [];
	const session: SessionLike = {
		sessionId: "session-a",
		projections: { faceOf: () => ({ getSnapshot: () => outline }) },
		remote: {
			session: {
				page: async (request): Promise<{ ok: true; value: Page } | { ok: false; error: unknown }> => {
					const through = (request.throughSeq as number | undefined) ?? tail;
					calls.push(request.throughSeq as number | undefined);
					const records = recordsThrough(through);
					return { ok: true, value: { records, hasMore: through > 1 } };
				},
			},
		},
		...sessionStubs(),
	};
	return { session, calls };
}

const outline = [
	{ turn: 1, seq: 10 },
	{ turn: 2, seq: 21 },
	{ turn: 3, seq: 37 },
	{ turn: 4, seq: 50 },
	{ turn: 5, seq: 70 },
];

test("bounded cache evicts least-recently-used pages by count and oversized pages", () => {
	const cache = new BoundedPageCache(2, 1000);
	const page = (size: number): Page => ({
		records: Array.from({ length: size }, (_, index) => ({
			type: "event" as const,
			event: { seq: index + 1, type: "sample", data: "x" },
		})),
		hasMore: false,
	});
	cache.write("a", page(1));
	cache.write("b", page(1));
	assert.ok(cache.read("a"));
	cache.write("c", page(1));
	assert.equal(cache.read("b"), undefined);
	assert.ok(cache.read("a"));
	assert.ok(cache.read("c"));
	cache.write("huge", page(1000));
	assert.equal(cache.read("huge"), undefined);
});

test("adaptive radius shrinks dense neighborhoods and grows sparse ones within policy bounds", () => {
	const dense = Array.from({ length: 9 }, (_, index) => ({ turn: index + 1, seq: index * 80 }));
	assert.equal(adaptiveRadius(dense, 5, { preferred: 2, max: 3, budget: 250 }), 1);
	const sparse = Array.from({ length: 9 }, (_, index) => ({ turn: index + 1, seq: index * 5 }));
	assert.equal(adaptiveRadius(sparse, 5, { preferred: 1, max: 3, budget: 500 }), 3);
	assert.equal(adaptiveRadius(dense, 5, { preferred: 2, min: 2, max: 3, budget: 1 }), 2);
});

test("immutable target windows reuse cached pages while tail windows always refetch", async () => {
	const cache = new BoundedPageCache();
	const historical = fakeSession(outline);
	const first = await fetchHistoryWindow(historical.session, 3, { limit: 20, radius: 1, cache });
	const second = await fetchHistoryWindow(historical.session, 3, { limit: 20, radius: 1, cache });
	assert.deepEqual(first, second);
	assert.equal(historical.calls.length, 1);
	assert.equal(first?.records[0]?.event.seq, 21);

	const latest = fakeSession(outline);
	await fetchHistoryWindow(latest.session, 5, { limit: 20, radius: 2, cache });
	await fetchHistoryWindow(latest.session, 5, { limit: 20, radius: 2, cache });
	assert.equal(latest.calls.length, 2);
	assert.equal(latest.calls[0], undefined);
});

test("a history window stitches backward pages when a turn is larger than one page", async () => {
	const calls: (number | undefined)[] = [];
	const all = recordsThrough(45);
	const session: SessionLike = {
		sessionId: "session-large-turn",
		projections: {
			faceOf: () => ({
				getSnapshot: () => [
					{ turn: 1, seq: 1 },
					{ turn: 2, seq: 5 },
					{ turn: 3, seq: 30 },
					{ turn: 4, seq: 40 },
				],
			}),
		},
		remote: {
			session: {
				page: async (request) => {
					const through = (request.throughSeq as number | undefined) ?? 45;
					const limit = request.maxMessages as number;
					calls.push(request.throughSeq as number | undefined);
					const start = Math.max(1, through - limit + 1);
					return {
						ok: true,
						value: { records: all.slice(start - 1, through), hasMore: start > 1 },
					};
				},
			},
		},
		...sessionStubs(),
	};
	const window = await fetchHistoryWindow(session, 3, {
		limit: 10,
		radius: 1,
		cache: new BoundedPageCache(),
	});
	assert.equal(window?.records[0]?.event.seq, 5);
	assert.equal(window?.records.at(-1)?.event.seq, 45);
	assert.ok(window?.records.some((record) => record.event.seq === 30));
	assert.ok(window?.records.some((record) => record.event.seq === 45));
	assert.equal(window?.hasMore, true);
	assert.deepEqual(calls, [undefined, 35, 25, 15, 5]);
});

test("an edge window keeps the retained range while adding the target turns", async () => {
	const { session } = fakeSession(outline);
	const window = await fetchHistoryWindow(session, 2, {
		limit: 20,
		radius: 0,
		cache: new BoundedPageCache(),
		retain: { fromSeq: 37, throughSeq: 69 },
	});
	assert.equal(window?.records[0]?.event.seq, 21);
	assert.equal(window?.records.at(-1)?.event.seq, 69);
	assert.ok(window?.records.some((record) => record.event.seq === 50));
	assert.ok(window?.records.some((record) => record.event.seq === 69));
});
