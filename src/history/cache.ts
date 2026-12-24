/** Bounded LRU cache of immutable historical pages fetched from the session transport. */

import type { Page } from "./plan.ts";

/** Minimal page-cache contract used by the history session adapter. */
export type PageCache = {
	read(key: string): Page | undefined;
	write(key: string, page: Page): void;
};

/** One retained page and its approximate payload size. */
type CacheEntry = { page: Page; bytes: number };

/** Estimate retained size without a main-thread JSON.stringify of every page. */
function estimateBytes(page: Page): number {
	return 128 + page.records.length * 128;
}

/** LRU cache bounded by both entry count and approximate UTF-16 payload size. */
export class BoundedPageCache implements PageCache {
	private readonly entries = new Map<string, CacheEntry>();
	private totalBytes = 0;
	private readonly maxEntries: number;
	private readonly maxBytes: number;

	constructor(maxEntries = 24, maxBytes = 16 * 1024 * 1024) {
		this.maxEntries = Math.max(1, Math.trunc(maxEntries));
		this.maxBytes = Math.max(1, maxBytes);
	}

	/** Return and refresh one cached page. */
	read(key: string): Page | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.page;
	}

	/** Store a page and evict the least recently used entries over budget. */
	write(key: string, page: Page): void {
		Object.freeze(page.records);
		Object.freeze(page);
		const bytes = estimateBytes(page);
		if (bytes > this.maxBytes / 2) return;
		const previous = this.entries.get(key);
		if (previous) {
			this.totalBytes -= previous.bytes;
			this.entries.delete(key);
		}
		this.entries.set(key, { page, bytes });
		this.totalBytes += bytes;
		while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
			const oldest = this.entries.keys().next().value as string | undefined;
			if (oldest === undefined) break;
			const entry = this.entries.get(oldest);
			if (entry) this.totalBytes -= entry.bytes;
			this.entries.delete(oldest);
		}
	}

	/** Drop every cached page. */
	clear(): void {
		this.entries.clear();
		this.totalBytes = 0;
	}

	/** Number of retained pages (diagnostics/tests). */
	get size(): number {
		return this.entries.size;
	}
}
