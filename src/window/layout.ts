/** Keys are unique throughout a conversation, even across turn boundaries. */
export type Turn = { id: string; keys: readonly string[] };

/** Additional turns and rows to keep on each side of the viewport. */
export type Preload = { overscan: number; inner: number; pinned: ReadonlySet<string> };

/** A row occupies a half-open vertical interval in the shared scroll space. */
type Row = { key: string; top: number; height: number; turn: number; index: number; estimated: boolean };

/** Compute scroll offsets once per data or measurement revision. */
export function layout(groups: readonly Turn[], heights: ReadonlyMap<string, number>) {
	const rows: Row[] = [];
	const positions = new Map<string, Row>();
	const starts: number[] = [];
	let total = 0;
	for (const group of groups) {
		if (!group.keys.length) continue;
		const turn = starts.push(rows.length) - 1;
		for (const key of group.keys) {
			const known = heights.get(key);
			const height = known ?? 80;
			const row = { key, top: total, height, turn, index: rows.length, estimated: known === undefined };
			rows.push(row);
			positions.set(key, row);
			total += height;
		}
	}
	starts.push(rows.length);
	return { rows, starts, positions, total };
}

/** Cumulative heights and direct key lookup for one snapshot. */
export type Layout = ReturnType<typeof layout>;

/** Find the row at a pixel, treating the viewport's lower edge as exclusive. */
export function rowAt({ rows }: Layout, pixel: number, exclusive = false) {
	let lo = 0;
	let hi = rows.length;
	while (lo < hi) {
		const mid = Math.floor((lo + hi) / 2);
		const edge = rows[mid].top;
		if (edge < pixel || (!exclusive && edge === pixel)) lo = mid + 1;
		else hi = mid;
	}
	return rows[Math.max(0, lo - 1)];
}

/** Mount the visible slice of each turn, plus the nearest edge of preloaded turns. */
export function visibleRows(index: Layout, view: { top: number; height: number }, options: Preload) {
	const { rows, starts, positions } = index;
	if (!rows.length) return [];
	const first = rowAt(index, view.top);
	const last = rowAt(index, view.top + view.height, true);
	const selected = new Set<Row>();
	const from = Math.max(0, first.turn - options.overscan);
	const to = Math.min(starts.length - 2, last.turn + options.overscan);
	for (let turn = from; turn <= to; ++turn) {
		const start = starts[turn];
		const end = starts[turn + 1] - 1;
		const lower = Math.max(start, Math.min(end, first.index) - options.inner);
		const upper = Math.min(end, Math.max(start, last.index) + options.inner);
		for (let i = lower; i <= upper; i++) selected.add(rows[i]);
	}
	for (const key of options.pinned) {
		const row = positions.get(key);
		if (row) selected.add(row);
	}
	return Array.from(selected).sort((a, b) => a.index - b.index);
}
