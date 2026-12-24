import { strict as assert } from "node:assert";
import { test } from "node:test";
import { canSleep, hasWideTable, isLeafSettled } from "../src/native/leaf-policy.ts";
import { type HideTask, scheduleLeafHide, verifyLeafHide } from "../src/native/leaf-visibility.ts";

test("settledness distinguishes active tool and assistant nodes", () => {
	assert.equal(isLeafSettled("tool", { phase: "result" }), true);
	assert.equal(isLeafSettled("tool", { phase: "preparing" }), false);
	assert.equal(isLeafSettled("node", { node: { data: { status: "settled" } } }), true);
	assert.equal(isLeafSettled("node", { node: { data: { status: "running" } } }), false);
	assert.equal(isLeafSettled("node", { node: { data: { status: "interrupted" } } }), true);
});

test("interaction guards keep focused, selected, and expanded leaves mounted", () => {
	const selection = {
		isCollapsed: true,
		containsNode: () => false,
	};
	const box = (active: boolean, matched: string | null) =>
		({
			ownerDocument: { activeElement: active ? {} : null, getSelection: () => selection },
			contains: () => active,
			querySelector: () => matched,
		}) as unknown as HTMLElement;
	assert.equal(canSleep(box(false, null)), true);
	assert.equal(canSleep(box(true, null)), false);
	assert.equal(canSleep(box(false, "details[open]")), false);
	assert.equal(hasWideTable(box(false, ".md-table-wide")), true);
	assert.equal(hasWideTable(box(false, null)), false);
});

test("a hide batch restores its tasks when layout height drifts", async () => {
	const root = { scrollHeight: 100 } as unknown as HTMLElement;
	let restored = 0;
	let failed = 0;
	const task: HideTask = {
		run() {
			// The mounted height changes, simulating a Reconciliation mismatch.
			Reflect.set(root, "scrollHeight", 80);
		},
		restore() {
			restored++;
		},
		fail() {
			failed++;
		},
	};
	scheduleLeafHide(root, task, 0);
	await new Promise((resolve) => setTimeout(resolve, 5));
	verifyLeafHide(root);
	assert.equal(restored, 1);
	assert.equal(failed, 1);
});

test("a stable hide batch leaves tasks hidden", async () => {
	const root = { scrollHeight: 100 } as unknown as HTMLElement;
	let restored = 0;
	const task: HideTask = {
		run() {},
		restore() {
			restored++;
		},
		fail() {},
	};
	scheduleLeafHide(root, task, 0);
	await new Promise((resolve) => setTimeout(resolve, 5));
	verifyLeafHide(root);
	assert.equal(restored, 0);
});

test("live output growth during a hide batch does not trigger fallback", async () => {
	const root = { scrollHeight: 100 } as unknown as HTMLElement;
	let restored = 0;
	let failed = 0;
	const task: HideTask = {
		run() {},
		restore() {
			restored++;
		},
		fail() {
			failed++;
		},
	};
	scheduleLeafHide(root, task, 0);
	Reflect.set(root, "scrollHeight", 180);
	await new Promise((resolve) => setTimeout(resolve, 5));
	verifyLeafHide(root);
	assert.equal(restored, 0);
	assert.equal(failed, 0);
});

test("a later tail deferral is not shortened by an immediate hide task", async () => {
	const root = { scrollHeight: 100 } as unknown as HTMLElement;
	let hiddenAt = 0;
	const task: HideTask = {
		run() {
			hiddenAt = Date.now();
		},
		restore() {},
		fail() {},
	};
	const immediate: HideTask = { run() {}, restore() {}, fail() {} };
	scheduleLeafHide(root, immediate, 0);
	const started = Date.now();
	scheduleLeafHide(root, task, 40);
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal(hiddenAt > 0, true);
	assert.equal(hiddenAt - started >= 35, true);
});
