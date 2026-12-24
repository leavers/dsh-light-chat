/** Version-pinned adapters over the DSH client Session runtime. */

import type { PageCache } from "./cache.ts";
import {
	type HistoryRecord,
	type OutlineTurn,
	outlineTurns,
	type Page,
	planWindow,
	trimRecords,
	turnIndexAt,
} from "./plan.ts";

const MAX_FETCH_PAGES = 8;

/** One window change accepted by the DSH event source. */
export type HistoryWindow = readonly HistoryRecord[];
/** The only methods the controller needs from a client Session. */
export type SessionLike = {
	sessionId: string;
	address?: unknown;
	remote?: {
		session?: {
			page(
				request: Record<string, unknown>,
			): Promise<{ ok: true; value: Page } | { ok: false; error: unknown }>;
		};
	};
	projections?: { faceOf(key: string): { getSnapshot(): unknown } };
	eventSource?: { getSnapshot(): { entries: HistoryWindow } };
	notifier?: { markDirty(): void };
	installWindow?(
		entries: HistoryWindow,
		hasMore: boolean,
		projections?: unknown,
		assistantStream?: unknown,
	): void;
	loadOlder(options?: unknown): Promise<void>;
	loadThrough(seq: number): Promise<void>;
	consumeOlder(): boolean;
	acceptEventChange(change: unknown): void;
	resync(): Promise<void>;
	historyLoadStatus?: string;
	openState?: string;
	events?: unknown;
};

/** Read the durable turn outline projection. */
export function sessionOutline(session: SessionLike): OutlineTurn[] {
	return outlineTurns(session.projections?.faceOf("turnOutline")?.getSnapshot());
}

/** Read the currently installed event window. */
export function sessionEntries(session: SessionLike): HistoryWindow {
	return session.eventSource?.getSnapshot().entries ?? [];
}

/** Read the first and last sequence currently installed. */
export function sequenceBounds(entries: HistoryWindow): { first?: number; last?: number } {
	return { first: entries[0]?.event.seq, last: entries[entries.length - 1]?.event.seq };
}

/** Build the transport address for this session. */
export function historyAddress(session: SessionLike): Record<string, unknown> {
	const address = Reflect.get(session, "address");
	return address === undefined
		? { kind: "session", sessionId: session.sessionId }
		: { kind: "subagent", ...(address as Record<string, unknown>) };
}

/** Request one page ending at the given sequence, or at the log tail. */
async function pageAt(session: SessionLike, throughSeq: number | undefined, limit: number): Promise<Page> {
	const remote = session.remote?.session;
	if (!remote) throw new Error("session history transport is unavailable");
	const result = await remote.page({
		address: historyAddress(session),
		...(throughSeq === undefined ? {} : { throughSeq }),
		maxMessages: limit,
	});
	if (!result.ok) throw result.error;
	return result.value;
}

/** Key one immutable historical page by session identity and exact request bounds. */
function pageKey(session: SessionLike, throughSeq: number, limit: number): string {
	return `${session.sessionId}|${JSON.stringify(historyAddress(session))}|${limit}|${throughSeq}`;
}

/** One page request with its cache and immutability decision attached. */
type PageRequest = {
	throughSeq?: number;
	limit: number;
	cache: PageCache;
	cacheable: boolean;
};

/** Fetch one page, optionally reusing the bounded cache for immutable history bounds. */
async function cachedPageAt(session: SessionLike, request: PageRequest): Promise<Page> {
	const { throughSeq, limit, cache, cacheable } = request;
	if (throughSeq === undefined || !cacheable) return pageAt(session, throughSeq, limit);
	const key = pageKey(session, throughSeq, limit);
	const hit = cache.read(key);
	if (hit) return hit;
	const page = await pageAt(session, throughSeq, limit);
	cache.write(key, page);
	return page;
}

/** Inclusive sequence range that a replacement window must keep mounted. */
export type RetainedWindow = {
	fromSeq: number;
	throughSeq?: number;
};

/** Bounds and cache policy for one turn-centered history fetch. */
export type HistoryWindowRequest = {
	limit: number;
	radius: number;
	cache: PageCache;
	/** Current rendered window; edge loads keep it while adding the next turn range. */
	retain?: RetainedWindow;
};

/** Result of fetching one turn-centered history window. */
export type FetchedHistoryWindow = {
	records: HistoryRecord[];
	hasMore: boolean;
	projections?: unknown;
	assistantStream?: unknown;
};

/** Resolve the inclusive sequence bounds for a target plus the current window. */
function windowBounds(
	outline: ReturnType<typeof sessionOutline>,
	targetTurn: number,
	radius: number,
	retain?: RetainedWindow,
):
	| { slice: NonNullable<ReturnType<typeof planWindow>>; fromSeq: number; throughSeq: number | undefined }
	| undefined {
	const slice = planWindow(outline, targetTurn, radius);
	if (!slice) return undefined;
	let fromSeq = slice.fromSeq;
	let throughSeq = slice.throughSeq;
	if (retain) {
		fromSeq = Math.min(fromSeq, retain.fromSeq);
		throughSeq =
			throughSeq === undefined || retain.throughSeq === undefined
				? undefined
				: Math.max(throughSeq, retain.throughSeq);
	}
	return { slice, fromSeq, throughSeq };
}

/** Walk backward pages until the requested lower bound is covered. */
async function collectBackwardPages({
	session,
	outline,
	fromSeq,
	throughSeq,
	limit,
	cache,
}: {
	session: SessionLike;
	outline: ReturnType<typeof sessionOutline>;
	fromSeq: number;
	throughSeq: number | undefined;
	limit: number;
	cache: PageCache;
}): Promise<{ collected: HistoryRecord[]; projections: unknown; assistantStream: unknown }> {
	const newestStart = outline[outline.length - 1]?.seq;
	const cacheable = (seq: number | undefined): boolean =>
		seq !== undefined && newestStart !== undefined && seq < newestStart;
	const collected: HistoryRecord[] = [];
	let through = throughSeq;
	let projections: unknown;
	let assistantStream: unknown;
	for (let index = 0; index < MAX_FETCH_PAGES; index++) {
		const page = await cachedPageAt(session, {
			throughSeq: through,
			limit,
			cache,
			cacheable: cacheable(through),
		});
		if (index === 0) {
			projections = page.projections;
			assistantStream = page.assistantStream;
		}
		const firstPageSeq = page.records[0]?.event.seq;
		if (firstPageSeq === undefined) break;
		collected.unshift(...page.records);
		if (firstPageSeq <= fromSeq || !page.hasMore) break;
		const nextThrough = firstPageSeq - 1;
		if (nextThrough < 0 || (through !== undefined && nextThrough >= through)) break;
		through = nextThrough;
	}
	return { collected, projections, assistantStream };
}

/** Fetch a tail page and trim it to the planned turn window. */
export async function fetchHistoryWindow(
	session: SessionLike,
	targetTurn: number,
	request: HistoryWindowRequest,
): Promise<FetchedHistoryWindow | undefined> {
	const { limit, radius, cache, retain } = request;
	const outline = sessionOutline(session);
	const bounds = windowBounds(outline, targetTurn, radius, retain);
	if (!bounds) return undefined;
	const { collected, projections, assistantStream } = await collectBackwardPages({
		session,
		outline,
		fromSeq: bounds.fromSeq,
		throughSeq: bounds.throughSeq,
		limit,
		cache,
	});
	const records = trimRecords(collected, bounds.fromSeq);
	const first = records[0]?.event.seq;
	const last = records[records.length - 1]?.event.seq;
	if (first === undefined || last === undefined) return undefined;
	if (first > bounds.slice.targetSeq || last < bounds.slice.targetSeq) return undefined;
	// Native history paging only understands whole turns. If the first record is
	// already in the first turn, there is nothing earlier for it to request.
	return {
		records,
		hasMore: turnIndexAt(outline, first) > 0,
		projections,
		assistantStream,
	};
}
