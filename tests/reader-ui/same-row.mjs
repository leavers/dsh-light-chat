import assert from "node:assert/strict";

export const markdown =
	"**answer** [docs](https://example.org/a) and **answer** [docs](https://example.org/b)";

/** Hold only the frames requested during Escape so switching tabs wins the next paint. */
async function checkUnmount(page, input, visibleMark) {
	const word = "Benchmark question 3";
	await locate(page, input, word, visibleMark);
	const body = page.locator("[data-virtual-chat]").getByText(word, { exact: true });
	await body.click();
	await body.selectText();
	await input.click();
	await page.keyboard.insertText(word);
	await visibleMark(page, word);
	await page.evaluate(() => {
		const request = window.requestAnimationFrame;
		const cancel = window.cancelAnimationFrame;
		const pending = new Set();
		let id = 0;
		window.requestAnimationFrame = () => {
			pending.add(--id);
			return id;
		};
		window.cancelAnimationFrame = (key) => {
			if (!pending.delete(key)) cancel(key);
		};
		window.finishFrames = () => {
			window.requestAnimationFrame = request;
			window.cancelAnimationFrame = cancel;
			delete window.finishFrames;
			return pending.size;
		};
	});
	let remaining;
	try {
		await page.keyboard.press("Escape");
		assert.equal(await input.inputValue(), "");
		await page.evaluate(() => document.querySelector("[data-virtual-back]").click());
		await page.locator("[data-virtual-chat]").waitFor({ state: "detached" });
	} finally {
		remaining = await page.evaluate(() => window.finishFrames());
	}
	assert.equal(remaining, 0);
}

/** Navigate to a row without leaving it highlighted. */
async function locate(page, input, word, visibleMark) {
	await input.fill(word);
	await visibleMark(page, word);
	await page.keyboard.press("Escape");
	assert.equal(await input.inputValue(), "");
}

/** Match the row that contains the selection and verify both endpoints after remount. */
async function selectedText(page, target, word, visibleMark) {
	const input = page.locator("[data-virtual-chat]").getByRole("searchbox");
	await locate(page, input, word, visibleMark);
	await target.click();
	await target.evaluate((node) => getSelection().setBaseAndExtent(node.firstChild, 5, node.firstChild, 1));
	const state = () =>
		target.evaluate((node) => {
			const s = getSelection();
			return [
				s.toString(),
				s.anchorNode === node.firstChild,
				s.anchorOffset,
				s.focusNode === node.firstChild,
				s.focusOffset,
			];
		});
	const expected = [word.slice(1, 5), true, 5, true, 1];
	assert.deepEqual(await state(), expected);
	await input.click();
	await page.keyboard.insertText(word);
	await visibleMark(page, word);
	assert.ok(await input.evaluate((node) => document.activeElement === node));
	await page.keyboard.press("Escape");
	assert.deepEqual(await state(), expected);
}

/** Repeated labels must restore the exact link, even though it disappeared during search. */
export async function sameRow(t, page, visibleMark) {
	const reader = page.locator("[data-virtual-chat]");
	const input = reader.getByRole("searchbox");
	await t.test("restore selected user text", () =>
		selectedText(
			page,
			reader.getByText("Benchmark question 3", { exact: true }),
			"Benchmark question 3",
			visibleMark,
		),
	);
	await t.test("restore the second strong text", () =>
		selectedText(page, reader.locator("strong").nth(1), "answer", visibleMark),
	);
	await t.test("restore the second link with the same label", async () => {
		await locate(page, input, "answer", visibleMark);
		const link = reader.locator('a[href="https://example.org/b"]');
		await link.focus();
		await input.click();
		await page.keyboard.insertText("answer");
		await visibleMark(page, "answer");
		assert.equal(await link.count(), 0);
		await page.keyboard.press("Escape");
		assert.ok(await link.evaluate((node) => document.activeElement === node));
	});
	await t.test("unmount cancels pending selection work", () => checkUnmount(page, input, visibleMark));
}
