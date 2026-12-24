/** Pure turn-window planning. No React, DOM, or transport dependencies. */

export type OutlineTurn = { turn: number; seq: number };
/** Sequence bounds of one turn-centered history window. */
export type WindowSlice = {
	fromSeq: number;
	throughSeq?: number;
	targetSeq: number;
	beforeTurn: number;
	afterTurn: number;
};
/** One event record in the client Session's contiguous event window. */
export type HistoryRecord = { type: "event"; event: { seq: number; type: string; data: unknown } };
/**
 * One page returned by the host session-history transport. The wire page in
 * DSH 0.3.0-rc.4 only carries records/hasMore; the optional metadata fields
 * are forwarded when a transport supplies them, leaving native seeding intact.
 */
export type Page = {
	records: readonly HistoryRecord[];
	hasMore: boolean;
	projections?: unknown;
	assistantStream?: unknown;
};

/** Wire outline entries are untrusted; keep only usable turn/seq pairs in ascending order. */
export function outlineTurns(raw: unknown): OutlineTurn[] {
	if (!Array.isArray(raw)) return [];
	const turns: OutlineTurn[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object") continue;
		const turn = Reflect.get(item, "turn");
		const seq = Reflect.get(item, "seq");
		if (typeof turn === "number" && Number.isFinite(turn) && typeof seq === "number" && Number.isFinite(seq))
			turns.push({ turn, seq });
	}
	return turns.sort((a, b) => a.turn - b.turn);
}

/** Index of the outline turn that begins at or before seq, or -1. */
export function turnIndexAt(turns: readonly OutlineTurn[], seq: number): number {
	let index = -1;
	for (let i = 0; i < turns.length; i++) {
		const turn = turns[i];
		if (turn && turn.seq <= seq) index = i;
		else break;
	}
	return index;
}

/** Build a symmetric turn-centered window, with a cut before the next later turn. */
export function planWindow(
	turns: readonly OutlineTurn[],
	targetTurn: number,
	radius: number,
): WindowSlice | undefined {
	if (turns.length === 0) return undefined;
	const center = turns.findIndex((item) => item.turn === targetTurn);
	if (center < 0) return undefined;
	const safeRadius = Math.max(0, Math.trunc(radius));
	const before = Math.max(0, center - safeRadius);
	const after = Math.min(turns.length - 1, center + safeRadius);
	const from = turns[before];
	const target = turns[center];
	const next = turns[after + 1];
	if (!from || !target) return undefined;
	return {
		fromSeq: from.seq,
		throughSeq: next ? next.seq - 1 : undefined,
		targetSeq: target.seq,
		beforeTurn: from.turn,
		afterTurn: turns[after]?.turn ?? target.turn,
	};
}

/** Trim a fetched tail page to the planned lower bound, preserving page order. */
export function trimRecords(records: readonly HistoryRecord[], fromSeq: number): HistoryRecord[] {
	return records.filter((record) => record.event.seq >= fromSeq);
}

/** Whether a fetched page actually reached the target turn start. */
export function reachesTarget(page: Page, targetSeq: number): boolean {
	const first = page.records[0];
	return first !== undefined && first.event.seq <= targetSeq;
}

/** A wider replacement must still cover the visible range and its target turn. */
export function containsWindow(
	base: readonly HistoryRecord[],
	expanded: readonly HistoryRecord[],
	targetSeq: number | undefined,
): boolean {
	const oldFirst = base[0]?.event.seq;
	const oldLast = base[base.length - 1]?.event.seq;
	const first = expanded[0]?.event.seq;
	const last = expanded[expanded.length - 1]?.event.seq;
	if (oldFirst === undefined || oldLast === undefined || first === undefined || last === undefined)
		return false;
	if (first > oldFirst || last < oldLast) return false;
	if (targetSeq === undefined || first > targetSeq || last < targetSeq) return false;
	for (let index = 1; index < expanded.length; index++) {
		const previous = expanded[index - 1]?.event.seq;
		const current = expanded[index]?.event.seq;
		if (previous === undefined || current === undefined || current !== previous + 1) return false;
	}
	return true;
}

/** Find the previous/next outline turn around a loaded sequence range. */
export function neighborTurn(
	turns: readonly OutlineTurn[],
	firstSeq: number,
	lastSeq: number,
	direction: "older" | "newer",
): OutlineTurn | undefined {
	if (turns.length === 0) return undefined;
	if (direction === "older") {
		const first = turnIndexAt(turns, firstSeq);
		return first > 0 ? turns[first - 1] : undefined;
	}
	let last = turnIndexAt(turns, lastSeq);
	if (last < 0) last = 0;
	for (let i = last; i < turns.length; i++) {
		const item = turns[i];
		if (item && item.seq > lastSeq) return item;
	}
	return undefined;
}

/** True when the sequence range reaches the newest turn known to the outline. */
export function reachesNewest(turns: readonly OutlineTurn[], lastSeq: number): boolean {
	const newest = turns[turns.length - 1];
	return newest === undefined || lastSeq >= newest.seq;
}

/** Tunable limits for the event-density-based turn window. */
export type RadiusPolicy = {
	preferred: number;
	min: number;
	max: number;
	/** Estimated event count; sequence gaps stand in for unavailable message counts. */
	budget: number;
};

const DEFAULT_RADIUS_POLICY: RadiusPolicy = { preferred: 2, min: 0, max: 3, budget: 450 };

/** Estimate one turn's event count from the next outline boundary. */
function turnSpan(turns: readonly OutlineTurn[], index: number): number {
	const current = turns[index];
	if (!current) return 0;
	const next = turns[index + 1];
	if (next) return Math.max(1, next.seq - current.seq);
	const previous = turns[index - 1];
	return previous ? Math.max(1, current.seq - previous.seq) : 1;
}

/**
 * Choose a symmetric turn radius that keeps the estimated event count within budget.
 * The preferred radius is preserved for sparse sessions; dense turns shrink the window
 * to the target turn, and very sparse neighborhoods may grow up to the configured max.
 */
export function adaptiveRadius(
	turns: readonly OutlineTurn[],
	targetTurn: number,
	policy: Partial<RadiusPolicy> = {},
): number {
	const center = turns.findIndex((item) => item.turn === targetTurn);
	if (center < 0) return policy.preferred ?? DEFAULT_RADIUS_POLICY.preferred;
	const limits = { ...DEFAULT_RADIUS_POLICY, ...policy };
	const min = Math.max(0, Math.trunc(Math.min(limits.min, limits.max)));
	const max = Math.max(min, Math.trunc(limits.max));
	const preferred = Math.max(min, Math.min(max, Math.trunc(limits.preferred)));
	const budget = Math.max(1, limits.budget);
	const estimate = (radius: number): number => {
		const from = Math.max(0, center - radius);
		const to = Math.min(turns.length - 1, center + radius);
		let total = 0;
		for (let index = from; index <= to; index++) total += turnSpan(turns, index);
		return total;
	};
	let radius = preferred;
	while (radius > min && estimate(radius) > budget) radius--;
	while (radius < max && estimate(radius + 1) <= budget) radius++;
	return radius;
}
