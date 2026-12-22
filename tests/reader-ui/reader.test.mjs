import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { environment, start, until } from "../perf/host.mjs";
import { install } from "../perf/probe.mjs";
import {
	composerFocus,
	diagnostics,
	idleFold,
	longResult,
	messageSelection,
	rowFocus,
	selectedReply,
} from "./focus.mjs";
import { markdown, sameRow } from "./same-row.mjs";

const base = 80;
const lines = 105;
const result = "sample result abcdefghijklmnopqrstuvwxyz 12345678\n";
const homePrefix = "/tmp/dsh-reader-";

/** Always shut down the isolated web host before disposing of its temporary home. */
async function openReader(t, markdown) {
	const home = await mkdtemp(homePrefix);
	const trial = {
		home,
		config: { base, active: 0, lines, batches: 0, virtual: true, markdown },
		bundle: process.env.VIRTUAL_PACKAGE ?? fileURLToPath(new URL("../../", import.meta.url)),
		cleanups: [],
		log: "",
		controller: new AbortController(),
	};
	t.after(async () => {
		const results = await Promise.allSettled(trial.cleanups.map(async (cleanup) => cleanup()));
		assert.ok(home.startsWith(homePrefix) && (await realpath(home)) === home);
		await rm(home, { recursive: true, maxRetries: 3 });
		for (const result of results) if (result.status === "rejected") throw result.reason;
	});
	const url = await start(trial);
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH,
		headless: true,
		env: environment(home),
	});
	trial.cleanups.push(() => browser.close());
	const { origin } = new URL(url);
	const page = await browser.newPage({ locale: "en-US", viewport: { width: 1300, height: 800 } });
	page.setDefaultTimeout(7500);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
	await page.route("**/*", (route) =>
		new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
	);
	page.on("pageerror", (error) => trial.controller.abort(error));
	page.on("console", (msg) => {
		if (msg.type() === "error")
			trial.error = msg
				.text()
				.split("\n", 1)[0]
				.replace(/\?token=\S+/g, "[redacted]")
				.slice(0, 250);
	});
	await page.goto(url);
	await selectSession(page, trial);
	return { page, trial };
}

/** Select the synthetic session as soon as its tree item appears, including on reload. */
async function selectSession(page, trial) {
	await page.evaluate(install, true);
	await until(trial, async function virtualChat() {
		if (await page.locator("[data-virtual-chat] [role=alert]").count())
			throw Error(`Virtual reader failed during session binding. ${trial.error ?? ""}`);
		return page.evaluate(() => window.perfTrial.ready());
	});
}

/** Require a continuous run of hit tests after scroll and height corrections settle. */
async function visibleMark(page, needle) {
	const state = await page.evaluate(async (word) => {
		const deadline = performance.now() + 4000;
		let consecutive = 0;
		while (performance.now() < deadline) {
			await new Promise((resolve) => requestAnimationFrame(resolve));
			const mark = document.querySelector("[data-virtual-scroll] mark");
			const { x, y, width, height } = mark?.getClientRects()[0] ?? {};
			const visible =
				width &&
				height &&
				mark.textContent === word &&
				document.elementFromPoint(x + width / 2, y + height / 2) === mark;
			consecutive = visible ? consecutive + 1 : 0;
			if (consecutive >= 16) return "visible";
		}
		const scroll = document.querySelector("[data-virtual-scroll]");
		const y = scroll.querySelector("mark")?.getBoundingClientRect().y;
		return `mark y=${y}, scrollTop=${scroll.scrollTop}, viewport height=${innerHeight}`;
	}, needle);
	assert.equal(state, "visible");
}

/** Search offscreen, then wrap backwards to a match beyond the final row's preview. */
async function checkSearch(page, reader) {
	const input = reader.getByRole("searchbox");
	const needle = "12345678";
	const total = 2 * (base + 1) * lines;
	await input.fill(needle);
	await reader.getByText(`1/${total}`, { exact: true }).waitFor();
	await visibleMark(page, needle);
	const match = reader.locator("article[data-kind=tool]:has(mark)");
	assert.match(await match.locator("[aria-expanded=true]").innerText(), /Check sample 1 file 0/);
	await reader.getByRole("button", { name: /^(Next|下一条)$/ }).click();
	await reader.getByText(`2/${total}`, { exact: true }).waitFor();
	await visibleMark(page, needle);
	assert.equal(
		await match.locator("mark").evaluate((m) => m.previousSibling.textContent.split("12345678").length),
		2,
	);
	await reader.getByRole("button", { name: /^(Previous|上一条)$/ }).click();
	await reader.getByText(`1/${total}`, { exact: true }).waitFor();
	await input.click();
	await page.keyboard.press("Shift+Enter");
	await reader.getByText(`${total}/${total}`, { exact: true }).waitFor();
	await visibleMark(page, needle);
	assert.ok(
		(await match.locator("[aria-expanded=true]").innerText()).includes(`Check sample ${base + 1} file 1`),
	);
	assert.equal(await match.locator("mark").evaluate((m) => m.nextSibling?.textContent), "\n");
	await page.keyboard.press("Enter");
	await reader.getByText(`1/${total}`, { exact: true }).waitFor();
	await visibleMark(page, needle);
	return match;
}

/** Capture only synthetic session content and keep optional evidence outside the checkout's tracked files. */
async function capture(page, size) {
	if (process.env.READER_SCREENSHOTS !== "1") return;
	const path = fileURLToPath(new URL(`../../.agents/local/evidence/reader/${size}.png`, import.meta.url));
	await page.screenshot({ path });
}

/** Verify the same interactions at each size without changing the host session. */
async function interact(page, size) {
	const reader = page.locator("[data-virtual-chat]");
	const last = reader
		.locator("article[data-kind=tool]")
		.filter({ hasText: `Check sample ${base + 1} file 1` });
	await last.locator("[aria-expanded=false]").waitFor();
	assert.equal(await reader.getByText("Check sample 1 file 0", { exact: false }).count(), 0);
	assert.equal(await last.locator(".vc-body").count(), 0);
	const match = await checkSearch(page, reader);
	await capture(page, size);
	assert.ok(
		await reader.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
		"Reader overflows horizontally",
	);
	await match.getByRole("button", { name: /^(Copy|复制)$/ }).click();
	await match.getByRole("button", { name: /^(Copied|已复制)$/ }).waitFor();
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	assert.equal(
		copied,
		`bash\n{"description":"Check sample 1 file 0","command":"true"}\n${result.repeat(lines)}`,
	);
	for (let attempt = 0; attempt < 2; attempt++) {
		if (attempt) await reader.locator("[data-virtual-scroll]").evaluate((el) => el.scrollTo(0, 0));
		await reader.getByRole("button", { name: /^(Latest|回到最新)/ }).click();
		await last.locator("[aria-expanded=false]").waitFor();
		await page.waitForFunction(() => {
			const root = document.querySelector("[data-virtual-scroll]");
			return root && Math.abs(root.scrollHeight - root.clientHeight - root.scrollTop) < 2;
		});
	}
	assert.equal(await reader.getByRole("searchbox").inputValue(), "");
	assert.equal(await reader.locator("mark").count(), 0);
	const unique = "Check sample 4 file 0";
	const input = reader.getByRole("searchbox");
	await input.fill(unique);
	await visibleMark(page, unique);
	await reader.locator("[data-virtual-scroll]").evaluate((el) => el.scrollTo(0, el.scrollHeight));
	await reader.locator("mark").waitFor({ state: "detached" });
	await input.press("Enter");
	await visibleMark(page, unique);
}

test("search collapsed tool output, highlight in the viewport, copy the full row and return to latest", async (t) => {
	const { page, trial } = await openReader(t);
	await interact(page, "desktop");
	await page.reload();
	await selectSession(page, trial);
	await page.setViewportSize({ width: 390, height: 844 });
	await interact(page, "narrow");
	trial.controller.signal.throwIfAborted();
});

test("search focus and selection", async (t) => {
	const { page, trial } = await openReader(t);
	await t.test("Escape restores a row button after a distant search", () =>
		rowFocus(page, base + 1, visibleMark),
	);
	await t.test("Escape restores forward and backward selections in the official composer", () =>
		composerFocus(page),
	);
	await t.test("count focused rows and both chat and history subscriptions", () => diagnostics(page));
	await t.test("Escape keeps the first line of an open long result in view", () =>
		longResult(page, visibleMark),
	);
	await t.test("Escape restores a distant message selection", () => messageSelection(page, visibleMark));
	await t.test("disabling idle folding reveals a manually collapsed reply", () =>
		idleFold(page, visibleMark),
	);
	await t.test("enabling idle folding keeps selected text visible", () => selectedReply(page, visibleMark));
	trial.controller.signal.throwIfAborted();
});

test("restore a searched row after its highlighted body is replaced", async (t) => {
	const { page, trial } = await openReader(t, markdown);
	await sameRow(t, page, visibleMark);
	trial.controller.signal.throwIfAborted();
});
