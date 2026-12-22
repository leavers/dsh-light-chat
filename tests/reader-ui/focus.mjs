import assert from "node:assert/strict";

/** Exercise Escape on the current focus without letting a locator focus the input for us. */
async function exitSearch(page, input) {
	assert.ok(await input.evaluate((node) => node === document.activeElement));
	await page.keyboard.press("Escape");
	assert.equal(await input.inputValue(), "");
}

/** Let React, the browser selection and resize observation settle before reading state. */
async function settle(page) {
	await page.evaluate(async () => {
		for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
	});
}

/** Leave the original button well outside the viewport before returning focus. */
export async function rowFocus(page, last, visibleMark) {
	const reader = page.locator("[data-virtual-chat]");
	const source = reader.getByRole("button", { name: new RegExp(`Check sample ${last} file 1`) });
	await source.focus();
	const input = reader.getByRole("searchbox");
	await input.click();
	await page.keyboard.insertText("12345678");
	await visibleMark(page, "12345678");
	assert.match(await reader.locator("article:has(mark) .vc-head").innerText(), /Check sample 1 file 0/);
	await exitSearch(page, input);
	await settle(page);
	assert.equal(await source.and(page.locator(":focus")).count(), 1);
	await input.click();
	assert.equal(await source.count(), 1, "Original button lost on re-entering search");
	await page.keyboard.insertText("12345678");
	const next = reader.getByRole("button", { name: /^(Next|下一条)$/ });
	await next.click();
	assert.equal(await source.count(), 1, "Original button lost when moving between search controls");
	assert.equal(await next.and(page.locator(":focus")).count(), 1);
	await page.keyboard.press("Escape");
	await settle(page);
	assert.equal(await source.and(page.locator(":focus")).count(), 1);
}

/** Use physical keys to select the same draft in both directions, without submitting it. */
export async function composerFocus(page) {
	const composer = page.locator(
		"[data-composer-input][contenteditable=true], [contenteditable=true][role=textbox]",
	);
	const input = page.locator("[data-virtual-chat]").getByRole("searchbox");
	await composer.click();
	const draft = "ExampleDraft";
	await page.keyboard.insertText(draft);
	for (const forward of [true, false]) {
		await page.keyboard.press(forward ? "Home" : "End");
		await page.keyboard.press(forward ? "Shift+End" : "Shift+Home");
		const selection = () =>
			composer.evaluate((node) => {
				const sel = getSelection();
				return [node === document.activeElement, sel.toString(), sel.anchorOffset, sel.focusOffset];
			});
		const expected = [true, draft, forward ? 0 : draft.length, forward ? draft.length : 0];
		assert.deepEqual(await selection(), expected);
		await input.click();
		await page.keyboard.insertText("no such result");
		await exitSearch(page, input);
		assert.deepEqual(await selection(), expected);
		await page.locator("[data-virtual-settings]").click();
		await page.locator("[data-virtual-options] input[name=inner]").fill(forward ? "6" : "4");
		await page.locator("[data-virtual-options]").getByRole("button", { name: "Close" }).click();
		await composer.focus();
		assert.deepEqual(await selection(), expected, "Numeric settings edited");
	}
}

/** Verify focus retention independently of the active search and of running steps. */
export async function diagnostics(page) {
	const reader = page.locator("[data-virtual-chat]");
	const pinned = reader.locator("[data-virtual-pinned]");
	const count = async () => Number(await pinned.getAttribute("data-virtual-pinned"));
	const input = reader.getByRole("searchbox");
	await reader.locator("[data-virtual-settings]").focus();
	await settle(page);
	const initial = await count();
	await reader.locator("article button").first().focus();
	await settle(page);
	assert.equal(await count(), initial + 1);
	await input.click();
	await settle(page);
	assert.equal(await count(), initial + 1);
	await reader.locator("[data-virtual-settings]").focus();
	await settle(page);
	assert.equal(await count(), initial);
	assert.equal(await reader.locator("[data-virtual-subs]").getAttribute("data-virtual-subs"), "2");
}

/** An explicitly open long result must stay at its first line when the mark disappears. */
export async function longResult(page, visibleMark) {
	const reader = page.locator("[data-virtual-chat]");
	const input = reader.getByRole("searchbox");
	const start = reader.getByRole("button", { name: /Check sample 1 file 0/ });
	await input.fill("Check sample 1 file 0");
	await visibleMark(page, "Check sample 1 file 0");
	await exitSearch(page, input);
	await start.click();
	assert.equal(await start.getAttribute("aria-expanded"), "true");
	await input.fill("12345678");
	await visibleMark(page, "12345678");
	const scroll = reader.locator("[data-virtual-scroll]");
	const top = await scroll.evaluate((node) => node.scrollTop);
	await exitSearch(page, input);
	await settle(page);
	assert.ok(
		Math.abs((await scroll.evaluate((node) => node.scrollTop)) - top) < 2,
		"Exit moved away from the first line",
	);
}

/** Select real transcript text on a row that will otherwise unmount during search. */
export async function messageSelection(page, visibleMark) {
	const reader = page.locator("[data-virtual-chat]");
	const input = reader.getByRole("searchbox");
	const text = "Benchmark question 3";
	await input.fill(text);
	await visibleMark(page, text);
	await exitSearch(page, input);
	const body = reader.getByText(text, { exact: true });
	await body.click();
	await body.selectText();
	const selected = () => page.evaluate(() => getSelection().toString());
	assert.equal(await selected(), text);
	await input.click();
	await page.keyboard.insertText("12345678");
	await visibleMark(page, "12345678");
	assert.equal(await body.count(), 1, "Selected message unmounted during search");
	await exitSearch(page, input);
	await settle(page);
	assert.equal(await body.count(), 1, "Selected message unmounted after Escape");
	assert.equal(await selected(), text);
	await page.evaluate(() => getSelection().removeAllRanges());
	await settle(page);
	assert.equal(await body.count(), 0, "Cleared selection still retains an offscreen row");
}

/** An older reply must remain accessible after disabling idle folding. */
export async function idleFold(page, visibleMark) {
	const reader = page.locator("[data-virtual-chat]");
	const input = reader.getByRole("searchbox");
	const text = "Progress 77 checking sample files and comparing the results.";
	await input.fill(text);
	await visibleMark(page, text);
	await exitSearch(page, input);
	const body = reader.getByText(text, { exact: true });
	await body.waitFor();
	const row = reader.locator("[data-virtual-step]").filter({ has: page.getByText(text, { exact: true }) });
	const key = await row.getAttribute("data-key");
	const toggle = reader.locator(`[data-key="${key}"] button[aria-expanded]`);
	const settings = reader.locator("[data-virtual-settings]");
	const fold = reader.locator("input[name=idleFold]");
	await settings.click();
	await fold.check();
	await page.keyboard.press("Escape");
	await settle(page);
	// The host width handle overlaps the left side of a full-width article.
	await toggle.click();
	await body.waitFor();
	await page.keyboard.press("Space");
	assert.equal(await body.count(), 0);
	await settings.click();
	await fold.uncheck();
	await page.keyboard.press("Escape");
	await settle(page);
	assert.ok(await body.isVisible());
}

/** Change the preference via the keyboard so the transcript selection is undisturbed. */
export async function selectedReply(page, visibleMark) {
	const reader = page.locator("[data-virtual-chat]");
	const text = "Progress 70 checking sample files and comparing the results.";
	const input = reader.getByRole("searchbox");
	await input.fill(text);
	await visibleMark(page, text);
	await exitSearch(page, input);
	const body = reader.getByText(text, { exact: true });
	await reader.locator("[data-virtual-settings]").click();
	await reader.locator("input[name=idleFold]").focus();
	await body.selectText();
	await settle(page);
	assert.equal(await page.evaluate(() => getSelection().toString()), text);
	await page.keyboard.press("Space");
	await settle(page);
	assert.ok(await reader.locator("input[name=idleFold]").isChecked());
	assert.equal(await page.evaluate(() => getSelection().toString()), text);
	assert.ok(await body.isVisible());
}
