import type { Row } from "../data/project.ts";
/** Offsets refer to the original UTF-16 source, even for case-insensitive searches. */
export type Hit = { key: string; offset: number; length: number };

/** A search has one compressed list of source offsets for each matching row. */
export type Hits = { length: number; at(i: number): Hit | undefined };
/** An immutable sequence of displayed rows, searchable only when keys are unique. */
type Index = { map: ReadonlyMap<string, Row>; ambiguous: boolean };
const stride = 128;
const pageSize = 32768;

/** Case folding must keep original UTF-16 offsets. Avoid expanding dotted I, sharp S and ligatures. */
function fold(text: string) {
	if (!/\P{ASCII}/u.test(text) || !/[İΣς]|(?![a-z])\p{Changes_When_Uppercased}/u.test(text))
		return text.toLowerCase();
	return text.replace(/[A-Z]|\P{ASCII}/gu, (value) => {
		if (value === "ı" || value === "İ") return value;
		const upper = value.toUpperCase();
		const lower = (upper.length === value.length ? upper : value).toLowerCase();
		return lower.length === value.length ? lower : value;
	});
}

/** Find the checkpoint immediately before the requested match. */
function bucket<T extends { start: number }>(items: T[], i: number) {
	let lo = 0,
		hi = items.length;
	while (lo + 1 < hi) {
		const mid = (lo + hi) >>> 1;
		if (items[mid].start <= i) lo = mid;
		else hi = mid;
	}
	return items[lo];
}
/** Overlap slices by one partial match, skipping any prefix already consumed on the previous page. */
function* scan(text: string, term: string) {
	const offsets: { pos: number; start: number; end: number }[] = [];
	let count = 0;
	let from = 0;
	while (from + term.length <= text.length) {
		const stop = Math.min(text.length, from + pageSize);
		const chunk = fold(text.slice(from, stop + term.length - 1));
		let next = chunk.indexOf(term);
		let end = stop;
		while (next >= 0) {
			const pos = from + next;
			const previous = offsets[offsets.length - 1];
			if (!previous || count - previous.start === stride || pos - previous.pos >= pageSize)
				offsets.push({ pos, start: count, end: pos + term.length });
			else previous.end = pos + term.length;
			count++;
			end = Math.max(end, from + next + term.length);
			next = chunk.indexOf(term, next + term.length);
		}
		from = end;
		if (from < text.length) yield;
	}
	return {
		count,
		offset(i: number) {
			const { pos, start, end } = bucket(offsets, i);
			let left = i - start;
			if (!left) return pos;
			const chunk = fold(text.slice(pos, end));
			let at = 0;
			while (left-- > 0) at = chunk.indexOf(term, at + term.length);
			return pos + at;
		},
	};
}
/** Each cache belongs to just one query. Immutable rows can be reused across appends. */
export function createSearch(query: string) {
	const term = fold(query);
	/** Cached offsets are independent of the display order of a row. */
	type RowHits = { count: number; offset(i: number): number };
	const seen = new WeakMap<Row, RowHits>();
	/** Share the same iterator between static lookups and the live reader. */
	function* pages(index: Index): Generator<void, Hits> {
		let length = 0;
		const ranges: { key: string; start: number; result: RowHits }[] = [];
		if (term && !index.ambiguous)
			for (const [key, row] of index.map) {
				let result = seen.get(row);
				if (!result) {
					result = yield* scan(row.text, term);
					seen.set(row, result);
				}
				if (result.count) ranges.push({ key, start: length, result });
				length += result.count;
				yield;
			}
		return {
			length,
			at(i: number) {
				if (!Number.isInteger(i) || i < 0 || i >= length) return;
				const row = bucket(ranges, i);
				return { key: row.key, offset: row.result.offset(i - row.start), length: term.length };
			},
		};
	}
	/** Scan synchronously only for non-UI callers. */
	function lookup(index: Index) {
		const it = pages(index);
		let part = it.next();
		while (!part.done) part = it.next();
		return part.value;
	}
	lookup.scan = async (index: Index, signal: AbortSignal) => {
		const it = pages(index);
		while (!signal.aborted) {
			const start = performance.now();
			do {
				const part = it.next();
				if (part.done) return part.value;
			} while (performance.now() - start < 5);
			await new Promise<void>((done) => setTimeout(done, 0));
		}
		return undefined;
	};
	return lookup;
}
