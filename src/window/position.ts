import { type Layout, rowAt } from "./layout.ts";
import type { Metrics } from "./measure.ts";

/** Each command has a sequence number so the same result can be revisited. */
export type Jump = { key: string; seq: number } | null;

/** Reading state stored independently from the measured pixel offsets. */
export type Position = {
	top: number;
	height: number;
	atBottom: boolean;
	key?: string;
	offset: number;
	jump: Jump;
	lastSearch?: Jump;
	center?: string;
	awaitingEnd?: string;
};

/** Current scroll preferences and viewport height. */
type Screen = { height: number; follow: boolean; jump: Jump; mark?: Metrics["mark"] };

/** Keep centering through measurement updates until an actual scroll takes precedence. */
function destination(jump: Jump, previous?: Position) {
	if (!jump) return;
	// A stream update can temporarily remove a highlight while the same query is rescanned.
	const last = jump.key === "$end" ? previous?.jump : previous?.lastSearch;
	if (last?.key === jump.key && last.seq === jump.seq) return previous?.center;
	return jump.key;
}

/** Preserve the offset into the first visible row, including after a history prepend. */
function restore(index: Layout, previous?: Position) {
	if (!previous?.key) return previous?.top ?? 0;
	const row = index.positions.get(previous.key);
	return row ? row.top + Math.min(previous.offset, row.height - 1) : previous.top;
}

/** Translate user movement, follow preference and reading anchors into a clamped viewport. */
export function locate(index: Layout, screen: Screen, previous?: Position, scrollTop?: number): Position {
	const { height, follow, jump } = screen;
	const end = Math.max(0, index.total - height);
	const target = scrollTop === undefined ? destination(jump, previous) : undefined;
	const rowToCenter = target === undefined ? undefined : index.positions.get(target);
	const tail = index.rows.at(-1);
	const latest = target === "$end" || (jump?.key === "$end" && tail && previous?.awaitingEnd === tail.key);
	const stick = latest || (follow && (previous?.atBottom ?? true));
	const mark = screen.mark && screen.mark.key === target ? screen.mark.offset : undefined;
	const desired = rowToCenter
		? rowToCenter.top + (mark ?? rowToCenter.height / 2) - height / 2
		: (scrollTop ?? (stick ? end : restore(index, previous)));
	const top = Math.min(end, Math.max(0, desired));
	const row = rowAt(index, top);
	return {
		top,
		height,
		atBottom: end - top <= 1,
		key: row?.key,
		offset: top - (row?.top ?? 0),
		jump,
		lastSearch: jump && jump.key !== "$end" ? jump : previous?.lastSearch,
		center: rowToCenter?.key,
		awaitingEnd: scrollTop === undefined && latest && tail?.estimated ? tail.key : undefined,
	};
}
