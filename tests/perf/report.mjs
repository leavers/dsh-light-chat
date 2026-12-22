import assert from "node:assert/strict";

// A collapsed tool group may update separately from the session status bar.
export function report(reading, expected) {
	const { last, status, p95, ticks } = reading;
	assert(Number.isInteger(last) && last > 0 && last <= expected, `Invalid rendered step ${last}/${expected}`);
	assert(ticks > 0 && Number.isFinite(p95), "No timer samples");
	return { ...reading, expected, lag: expected - last, statusLag: status == null ? null : expected - status };
}

export function check({ nodes, lag, p95 }) {
	assert(nodes > 0 && nodes <= 5000, `DOM ${nodes} outside 1–5000`);
	assert(lag <= 2, `Rendered tools lag by ${lag} steps`);
	assert(p95 <= 60, `Timer interval P95 ${p95} ms exceeds 60 ms`);
}

export function compare(baseline, virtual) {
	for (const [key, floor] of Object.entries({ p95: 10, lag: 2, nodes: 100 })) {
		const limit = baseline[key] + Math.max(floor, baseline[key] * 0.15);
		assert(
			virtual[key] <= limit,
			`${key} regressed from ${baseline[key]} to ${virtual[key]} (limit ${limit})`,
		);
	}
}
