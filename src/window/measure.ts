/** Dimensions from a single layout read, in CSS pixels. */
export type Metrics = {
	width: number;
	height: number;
	rows: ReadonlyMap<string, number>;
	mark?: { key: string; offset: number };
};

const cacheSize = 1024;

/** Avoid rebuilding the offset index after observing a row whose size is already known. */
function changed(old: Metrics, batch: Metrics) {
	if (old.rows.size > Math.max(cacheSize, batch.rows.size)) return true;
	if (old.width !== batch.width) return true;
	for (const [key, height] of batch.rows) {
		if (old.rows.get(key) !== height) return true;
	}
	return false;
}

/** Retain recent measurements only at the current width. Live selections may exceed the history budget. */
export function measure(old: Metrics, batch: Metrics): Metrics {
	if (!batch.width || !batch.height) return old;
	if (!changed(old, batch)) {
		const sameMark = old.mark?.key === batch.mark?.key && old.mark?.offset === batch.mark?.offset;
		return old.height === batch.height && sameMark ? old : { ...batch, rows: old.rows };
	}
	const rows = new Map(old.width === batch.width ? old.rows : []);
	for (const [key, height] of batch.rows) {
		rows.delete(key);
		rows.set(key, height);
	}
	const limit = Math.max(cacheSize, batch.rows.size);
	for (const key of rows.keys()) {
		if (rows.size <= limit) break;
		rows.delete(key);
	}
	return { ...batch, rows };
}
