import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createHistoryController } from "../src/history/controller.ts";
import type { HistoryRecord, Page } from "../src/history/plan.ts";
import type { SessionLike } from "../src/history/session.ts";

const outline = [
	{ turn: 1, seq: 10 },
	{ turn: 2, seq: 21 },
	{ turn: 3, seq: 37 },
	{ turn: 4, seq: 50 },
	{ turn: 5, seq: 72 },
];

function events(through: number, from = 1): HistoryRecord[] {
	return Array.from({ length: through - from + 1 }, (_, index) => ({
		type: "event" as const,
		event: { seq: from + index, type: "sample", data: null },
	}));
}

function fakeDocument(): Document & { querySelector: () => null } {
	return {
		addEventListener() {},
		removeEventListener() {},
		querySelector: () => null,
	} as unknown as Document & { querySelector: () => null };
}

function fakeSession(
	page: (request: Record<string, unknown>) => Promise<Page>,
	resync?: () => Promise<void>,
) {
	const calls: string[] = [];
	const installed: unknown[][] = [];
	const session = {
		sessionId: "session-controller",
		projections: { faceOf: () => ({ getSnapshot: () => outline }) },
		eventSource: { getSnapshot: () => ({ entries: events(80, 70) }) },
		notifier: { markDirty: () => calls.push("dirty") },
		remote: {
			session: {
				page: async (request: Record<string, unknown>) => {
					calls.push("page");
					return { ok: true as const, value: await page(request) };
				},
			},
		},
		installWindow: (...args: unknown[]) => {
			calls.push("install");
			installed.push(args);
		},
		loadOlder: async (_options?: unknown) => {
			calls.push("original-older");
		},
		loadThrough: async (_seq: number) => {
			calls.push("original-through");
		},
		consumeOlder: () => false,
		acceptEventChange: () => undefined,
		resync:
			resync ??
			(async () => {
				calls.push("resync");
			}),
		historyLoadStatus: "idle",
		openState: "open",
		events: {} as unknown,
	} satisfies SessionLike;
	return { session, calls, installed };
}

/** A Session with one installed window whose next replacement fails behind a resync gate. */
function failingAfterInstall(gate: Promise<void>) {
	let pageCalls = 0;
	const fixture = fakeSession(
		async () => {
			pageCalls++;
			if (pageCalls === 1) return { records: events(69), hasMore: true };
			throw new Error("history transport failed");
		},
		async () => {
			fixture.calls.push("resync-start");
			await gate;
			fixture.calls.push("resync-end");
		},
	);
	return fixture;
}

/** Install a history window, then expose a release for the next replacement's resync. */
async function installedWithGatedResync() {
	let release: (() => void) | undefined;
	const gate = new Promise<void>((done) => {
		release = done;
	});
	const { session, calls } = failingAfterInstall(gate);
	const controller = createHistoryController(session, fakeDocument());
	await session.loadThrough(21);
	return { session, calls, controller, release: () => release?.() };
}

test("dispose during an in-flight replacement clears loading and never installs", async () => {
	let resolve: ((page: Page) => void) | undefined;
	let started = () => {};
	const ready = new Promise<void>((done) => {
		started = done;
	});
	const { session, installed } = fakeSession(
		() =>
			new Promise<Page>((done) => {
				resolve = done;
				started();
			}),
	);
	const controller = createHistoryController(session, fakeDocument());
	const loading = session.loadThrough(10);
	await ready;
	controller();
	assert.equal((session as { historyLoadStatus?: string }).historyLoadStatus, "idle");
	resolve?.({ records: events(100), hasMore: false });
	await loading;
	assert.equal(installed.length, 0);
});

test("replacement forwarding preserves optional stream metadata for native installs", async () => {
	const projections = { seed: () => undefined };
	const assistantStream = { replace: () => undefined };
	const { session, installed } = fakeSession(async () => ({
		records: events(69),
		hasMore: true,
		projections,
		assistantStream,
	}));
	const controller = createHistoryController(session, fakeDocument());
	await session.loadThrough(21);
	controller();
	assert.ok(installed.length >= 1);
	assert.equal(installed[0]?.[2], projections);
	assert.equal(installed[0]?.[3], assistantStream);
});

test("installed windows keep native paging quiet while the controller owns the window", async () => {
	const { session, installed } = fakeSession(async () => ({
		records: events(69),
		hasMore: true,
	}));
	const controller = createHistoryController(session, fakeDocument());
	await session.loadThrough(21);
	assert.ok(installed.length >= 1);
	assert.equal(installed[0]?.[1], false);
	controller();
});

test("a failed replacement degrades to the native path with an idle status", async () => {
	const { session, calls } = fakeSession(async () => {
		throw new Error("history transport failed");
	});
	const controller = createHistoryController(session, fakeDocument());
	await session.loadThrough(10);
	assert.equal((session as { historyLoadStatus?: string }).historyLoadStatus, "idle");
	assert.equal(calls.includes("original-through"), true);
	controller();
});

test("a failed replacement waits for resync before forwarding the native request", async () => {
	const { session, calls, controller, release } = await installedWithGatedResync();
	const loading = session.loadThrough(10);
	await new Promise((done) => setTimeout(done, 0));
	assert.equal(calls.includes("original-through"), false);
	release();
	await loading;
	const resyncEnd = calls.indexOf("resync-end");
	const forwarded = calls.indexOf("original-through");
	assert.equal(resyncEnd >= 0 && forwarded > resyncEnd, true);
	controller();
});

test("a queued paging call waits for degradation and leaves no loading status", async () => {
	const { session, calls, controller, release } = await installedWithGatedResync();
	const first = session.loadThrough(10);
	const queued = session.loadThrough(10);
	await new Promise((done) => setTimeout(done, 0));
	release();
	await Promise.all([first, queued]);
	assert.equal((session as { historyLoadStatus?: string }).historyLoadStatus, "idle");
	assert.equal(calls.includes("original-through"), true);
	controller();
});

test("degrade exposes an error and skips native forwarding when resync fails", async () => {
	let pageCalls = 0;
	const { session, calls } = fakeSession(
		async () => {
			pageCalls++;
			if (pageCalls === 1) return { records: events(69), hasMore: true };
			throw new Error("history transport failed");
		},
		async () => {
			calls.push("resync");
			session.openState = "error";
			session.events = undefined;
		},
	);
	const controller = createHistoryController(session, fakeDocument());
	await session.loadThrough(21);
	await session.loadThrough(10);
	assert.equal((session as { historyLoadStatus?: string }).historyLoadStatus, "error");
	assert.equal(calls.includes("original-through"), false);
	controller();
});
