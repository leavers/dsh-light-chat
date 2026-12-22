import assert from "node:assert/strict";
import test from "node:test";
import { check, compare, report } from "./report.mjs";

const live = { nodes: 5000, p95: 60, max: 145, ticks: 12, last: 1239, status: 1241 };

test("measure lag against rendered tools even when status has caught up", () => {
	const result = report(live, 1241);
	assert.equal(result.lag, 2);
	assert.equal(result.statusLag, 0);
	check(result);
});

test("reject stale, incomplete or unbounded readings", () => {
	for (const change of [
		{ last: 1238 },
		{ last: null },
		{ last: 1242 },
		{ ticks: 0 },
		{ p95: null },
		{ p95: 61 },
		{ nodes: 5001 },
	]) {
		assert.throws(() => check(report({ ...live, ...change }, 1241)));
	}
});

test("pairwise CI check uses the larger of the absolute tolerance or 15%", () => {
	const baseline = { p95: 60, lag: 0, nodes: 1000 };
	compare(baseline, { p95: 70, lag: 2, nodes: 1150 });
	for (const change of [{ p95: 71 }, { lag: 3 }, { nodes: 1151 }])
		assert.throws(() => compare(baseline, { ...baseline, ...change }));
	compare({ p95: 100, lag: 20, nodes: 500 }, { p95: 115, lag: 23, nodes: 600 });
});
