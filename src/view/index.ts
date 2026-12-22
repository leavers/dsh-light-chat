import type { Row } from "../data/project.ts";
import { createSearch } from "./search.ts";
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
/** Only rows following the last read record are new. */
export function appended(index: ReturnType<typeof indexRows>, tail?: string) {
	const offset = tail === undefined ? undefined : index.offsets.get(tail);
	return offset === undefined ? 0 : index.map.size - offset - 1;
}

export { createSearch, type Hit, type Hits } from "./search.ts";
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
