import type { Row } from "../data/project.ts";
/** Group contiguous turns. Never overwrite either body on a duplicate key. */
export function indexRows(rows: readonly Row[]) {
	const index = collect(rows, false);
	return index.ambiguous ? collect(rows, true) : index;
}
/** Ambiguous snapshots must not reuse controls from a known record, even for the first duplicate. */
function collect(rows: readonly Row[], ambiguous: boolean) {
	const map = new Map<string, Row>();
	const pinned = new Set<string>();
	const groups: { id: string; keys: string[] }[] = [];
	const offsets = new Map<string, number>();
	let tail: string | undefined;
	let turn: number | undefined;
	for (const row of rows) {
		if (turn !== row.turn) {
			turn = row.turn;
			groups.push({ id: `${turn}:${groups.length}`, keys: [] });
		}
		const key = ambiguous ? `conflict:${map.size}:${row.key}` : row.key;
		if (map.has(key)) {
			ambiguous = true;
			break;
		}
		offsets.set(key, map.size);
		tail = key;
		map.set(key, row);
		groups[groups.length - 1].keys.push(key);
		if (row.running) pinned.add(key);
	}
	return { groups, map, pinned, ambiguous, lastTurn: turn, offsets, tail };
}
/** A hit is tied to the original UTF-16 string, including case-folding length changes. */
export type Hit = { key: string; offset: number; length: number };
/** Only rows following the last read record are new. */
export function appended(index: ReturnType<typeof indexRows>, tail?: string) {
	const offset = tail === undefined ? undefined : index.offsets.get(tail);
	return offset === undefined ? 0 : index.map.size - offset - 1;
}

/** Store one checkpoint per 128 matches. Long queries bypass engine regexp size limits. */
function scan(text: string, query: string, pattern: RegExp | null) {
	/** Start at a checkpoint, independent of previous lookups. */
	function next(offset: number) {
		if (!pattern) return text.indexOf(query, offset);
		pattern.lastIndex = offset;
		return pattern.exec(text)?.index ?? -1;
	}
	const stride = 128;
	const offsets: number[] = [];
	let count = 0;
	for (let n = next(0); n >= 0; n = next(n + query.length)) {
		if (count % stride === 0) offsets.push(n);
		count++;
	}
	return {
		count,
		offset(i: number) {
			let n = offsets[Math.floor(i / stride)];
			for (let left = i % stride; left > 0; left--) n = next(n + query.length);
			return n;
		},
	};
}
/** One query and its weakly held immutable row results belong to a single reader. */
export function createSearch(query: string) {
	const seen = new WeakMap<Row, ReturnType<typeof scan>>();
	const pattern =
		query.length <= 4096 ? new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu") : null;
	return (index: ReturnType<typeof indexRows>) => {
		let length = 0;
		const ranges: { key: string; start: number; result: ReturnType<typeof scan> }[] = [];
		if (query && !index.ambiguous)
			for (const [key, row] of index.map) {
				let result = seen.get(row);
				if (!result) {
					result = scan(row.text, query, pattern);
					seen.set(row, result);
				}
				if (result.count) ranges.push({ key, start: length, result });
				length += result.count;
			}
		return {
			length,
			at(i: number): Hit | undefined {
				if (!Number.isInteger(i) || i < 0 || i >= length) return;
				const row = ranges.find((r) => r.start + r.result.count > i);
				if (row) return { key: row.key, offset: row.result.offset(i - row.start), length: query.length };
			},
		};
	};
}
/** Search one static projection. */
export function matches(index: ReturnType<typeof indexRows>, query: string) {
	return createSearch(query)(index);
}
/** Truncate only the preview and preserve surrogate pairs. */
export function excerpt(text: string, limit: number) {
	if (!limit || text.length <= limit) return text;
	const tail = text.charCodeAt(limit);
	return text.slice(0, limit - Number(tail >= 0xdc00 && tail <= 0xdfff));
}
