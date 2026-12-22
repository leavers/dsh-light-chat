import type { Row } from "../data/project.ts";
/** Group contiguous turns. Never overwrite either body on a duplicate key. */
export function indexRows(rows: readonly Row[]) {
	const map = new Map<string, Row>();
	const pinned = new Set<string>();
	const groups: { id: string; keys: string[] }[] = [];
	let ambiguous = false;
	let turn: number | undefined;
	for (const row of rows) {
		if (turn !== row.turn) {
			turn = row.turn;
			groups.push({ id: `${turn}:${groups.length}`, keys: [] });
		}
		let key = row.key;
		while (map.has(key)) {
			ambiguous = true;
			key += "!";
		}
		map.set(key, row);
		groups[groups.length - 1].keys.push(key);
		if (row.running) pinned.add(key);
	}
	return { groups, map, pinned, ambiguous, lastTurn: turn };
}
/** A hit is tied to the original UTF-16 string, including case-folding length changes. */
export type Hit = { key: string; offset: number; length: number };
/** Search the complete projection, independent of expansion or viewport. */
export function matches(index: ReturnType<typeof indexRows>, query: string) {
	const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
	let length = 0;
	const ranges: { key: string; text: string; start: number; end: number }[] = [];
	if (query && !index.ambiguous)
		for (const [key, row] of index.map) {
			const text = row.text;
			const start = length;
			while (pattern.test(text)) length++;
			if (length > start) ranges.push({ key, text, start, end: length });
		}
	return {
		length,
		at(i: number): Hit | undefined {
			const row = ranges.find((r) => r.end > i);
			if (!row || i < row.start) return;
			pattern.lastIndex = 0;
			for (let n = row.start; n < i; n++) pattern.test(row.text);
			const m = pattern.exec(row.text);
			if (m) return { key: row.key, offset: m.index, length: m[0].length };
		},
	};
}
/** Truncate only the preview and preserve surrogate pairs. */
export function excerpt(text: string, limit: number) {
	if (!limit || text.length <= limit) return text;
	const tail = text.charCodeAt(limit);
	return text.slice(0, limit - Number(tail >= 0xdc00 && tail <= 0xdfff));
}
