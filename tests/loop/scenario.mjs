import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

async function openSession(page) {
	for (const name of ["Continue", "Close"]) {
		const button = page.getByRole("button", { name, exact: true });
		if (
			await button.waitFor({ timeout: 2000 }).then(
				() => true,
				() => false,
			)
		)
			await button.click();
	}
	const session = page.getByRole("treeitem", { name: /Loop scenario/ }).first();
	if (!(await session.isVisible()))
		await page
			.getByRole("treeitem", { name: /Example/ })
			.first()
			.click();
	await session.click();
	await page.getByText("Fixture ready", { exact: true }).first().waitFor();
	return session;
}

async function configure(page, changes) {
	if (!Object.keys(changes).length) return;
	const panel = page.locator("[data-virtual-options]");
	await page.locator("[data-virtual-settings]").click();
	if (changes.off) {
		await panel.getByRole("button", { name: "Turn off extras" }).click();
		changes = {
			batchMs: 0,
			hiddenMs: 0,
			preview: 0,
			offscreen: false,
			media: false,
			adaptive: false,
			idleFold: false,
			hud: false,
			autoReturn: false,
		};
		for (const [name, value] of Object.entries(changes)) {
			const input = panel.locator(`input[name=${name}]`);
			assert.equal(
				typeof value === "boolean" ? await input.isChecked() : Number(await input.inputValue()),
				value,
				name,
			);
		}
	} else {
		for (const [name, value] of Object.entries(changes)) {
			const field = panel.locator(`input[name=${name}]`);
			if (typeof value === "boolean") await field.setChecked(value);
			else await field.fill(String(value));
		}
	}
	await panel.getByRole("button", { name: "Close" }).click();
	await panel.waitFor({ state: "detached" });
	assert.ok(await page.locator("[data-light-chat]").isVisible());
	const settings = await page.evaluate(() => JSON.parse(localStorage.getItem("dsh-light-chat:settings:v1")));
	for (const [name, value] of Object.entries(changes)) assert.equal(settings[name], value, name);
}

async function selectLightChat(page) {
	const root = page.locator("[data-light-chat]");
	if (!(await root.isVisible()))
		await page
			.getByText(/^(Light Chat|轻量)$/)
			.first()
			.click();
	await root.waitFor();
}

async function remount(page, exit, check) {
	await exit.click();
	await page.locator("[data-light-chat]").waitFor({ state: "detached" });
	await check();
	await selectLightChat(page);
	await check();
}

async function draft(page, editor, virtual) {
	const original = await editor.elementHandle();
	await editor.fill("Run the loop");
	await editor.press("Shift+ArrowLeft");
	async function check() {
		assert.equal(await editor.count(), 1);
		assert.ok(await editor.evaluate((node, before) => node === before, original));
		await editor.focus();
		assert.equal(await editor.evaluate(() => window.getSelection()?.toString()), "p");
		assert.equal(await editor.innerText(), "Run the loop");
	}
	if (virtual) await selectLightChat(page);
	await check();
	if (virtual) {
		await configure(page, virtual);
		await check();
		await remount(page, page.locator("[data-virtual-back]"), check);
	}
	await original.dispose();
	await editor.press("End");
	await editor.press("Enter");
}

async function start(page, editor, virtual, record) {
	await draft(page, editor, virtual);
	const approve = page.getByRole("button", { name: "Allow once", exact: true });
	await approve.waitFor();
	await record({ callId: "accepted" });
	if (virtual) await remount(page, page.getByText("Chat", { exact: true }).first(), () => approve.waitFor());
	await approve.click();
	await page.getByRole("button", { name: "Reject", exact: true }).click();
	const choice = page.getByRole("radio", { name: "Indigo" });
	await choice.click();
	if (virtual)
		await remount(page, page.locator("[data-virtual-back]"), async () => {
			assert.ok(await choice.isChecked());
		});
	const answer = page.getByPlaceholder("Type your answer");
	await answer.fill("Midnight");
	await record({ callId: "choose" });
	if (virtual)
		await remount(page, page.locator("[data-virtual-back]"), async () => {
			assert.equal(await answer.inputValue(), "Midnight");
		});
	await answer.press("End");
	await answer.pressSequentially(" blue");
	await page
		.getByRole("button", { name: /^(Submit|Confirm)$/i })
		.first()
		.click();
	await page.getByText("Checkpoint reached").first().waitFor();
	await record({ text: "Checkpoint reached" });
}

async function scroll(page) {
	const list = page.locator("[data-virtual-scroll]");
	await list.evaluate(async (node) => {
		for (const edge of [0, 1, 0, 1]) {
			node.scrollTop = node.scrollHeight * edge;
			await new Promise((resolve) => requestAnimationFrame(resolve));
		}
	});
}

async function locate(reader, text) {
	await reader.getByRole("searchbox").fill(text);
	await reader.getByText("1/1", { exact: true }).waitFor();
	const hit = reader.locator("mark");
	await hit.filter({ hasText: text }).waitFor();
	assert.deepEqual(await hit.allTextContents(), [text]);
	await reader.page().waitForFunction((word) => {
		const mark = document.querySelector("[data-virtual-scroll] mark");
		if (mark?.textContent !== word) return false;
		const { x, y, width, height } = mark.getBoundingClientRect();
		return document.elementFromPoint(x + width / 2, y + height / 2) === mark;
	}, text);
}

export async function scenario({ page, virtual, home, compact, chat, onOpen }) {
	async function record(target) {
		const rows = await page.evaluate((target) => window.loopCheckpoint(target), {
			status: "settled",
			...target,
		});
		chat.push({ target, rows });
	}
	const session = await openSession(page);
	await onOpen?.(page);
	await record({ text: "Fixture ready" });
	const editor = page.locator("[data-composer-input][contenteditable=true]:visible");
	const send = async (s) => {
		await editor.fill(s);
		await editor.press("Enter");
	};
	const conversation = virtual ? page.locator("[data-light-chat]") : page;
	const see = (s) => conversation.getByText(s).first().waitFor();
	await start(page, editor, virtual, record);
	await send("Start waiting");
	await see("Waiting for input");
	await record({ text: "Waiting for input", status: "running" });
	if (virtual) {
		await scroll(page);
		if (virtual.hud) await configure(page, { hud: false, inner: 0 });
	}
	await page
		.getByRole("treeitem", { name: /Other session/ })
		.first()
		.click();
	await page.getByText("Other session ready", { exact: true }).last().waitFor();
	await session.click();
	if (virtual) await selectLightChat(page);
	await see("Waiting for input");
	await send("Additional input");
	await page.getByText("Additional input").first().waitFor();
	await writeFile(join(home, "release-input"), "");
	await see("Followup received");
	await record({ text: "Followup received" });
	await send("Interrupt this");
	await see("Waiting for stop");
	await record({ text: "Waiting for stop", status: "running" });
	await page.reload();
	await session.click();
	await onOpen?.(page);
	if (virtual) await selectLightChat(page);
	await see("Waiting for stop");
	await record({ text: "Waiting for stop", status: "running" });
	await page.getByRole("button", { name: /Stop/i }).first().click();
	await send("Continue after stop");
	await see("Resumed loop");
	await record({ text: "Resumed loop" });
	await send("Launch a child");
	await see("Child started");
	await record({ text: "Child started" });
	await writeFile(join(home, "release-child"), "");
	await see("Child finished");
	await record({ text: "Child finished" });
	if (virtual && compact) await locate(conversation, "Child finished");
	await send("/compact");
	if (compact) {
		await see(/Compacted \d+/);
		await send("After compaction");
	}
	await record({ text: "Loop complete" });
	if (virtual && compact) await locate(conversation, "Loop complete");
	await see("Loop complete");
}
