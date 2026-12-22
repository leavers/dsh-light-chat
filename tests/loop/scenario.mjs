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
	for (const [name, value] of Object.entries(changes)) {
		const field = panel.locator(`input[name=${name}]`);
		if (typeof value === "boolean") await field.setChecked(value);
		else await field.fill(String(value));
	}
	await panel.getByRole("button", { name: "Close" }).click();
	await panel.waitFor({ state: "detached" });
	const settings = await page.evaluate(() =>
		JSON.parse(localStorage.getItem("dsh-virtual-chat:settings:v1")),
	);
	for (const [name, value] of Object.entries(changes)) assert.equal(settings[name], value, name);
}

async function selectVirtual(page) {
	const root = page.locator("[data-virtual-chat]");
	if (!(await root.isVisible()))
		await page
			.getByText(/^(Virtual|轻量)$/)
			.first()
			.click();
	await root.waitFor();
}

async function remount(page, exit) {
	await exit.click();
	await page.locator("[data-virtual-chat]").waitFor({ state: "detached" });
	await selectVirtual(page);
}

async function start(page, editor, virtual) {
	await editor.fill("Run the loop");
	await editor.press("Shift+ArrowLeft");
	if (virtual) await selectVirtual(page);
	await editor.focus();
	assert.equal(await editor.evaluate(() => window.getSelection()?.toString()), "p");
	assert.equal(await editor.innerText(), "Run the loop");
	await editor.press("End");
	if (virtual) await configure(page, virtual);
	await editor.press("Enter");
	const approve = page.getByRole("button", { name: "Allow once", exact: true });
	await approve.waitFor();
	if (virtual) await remount(page, page.getByText("Chat", { exact: true }).first());
	await approve.click();
	await page.getByRole("button", { name: "Reject", exact: true }).click();
	await page.getByText("Indigo", { exact: true }).first().click();
	if (virtual) await remount(page, page.locator("[data-virtual-back]"));
	await page
		.getByRole("button", { name: /^(Submit|Confirm)$/i })
		.first()
		.click();
	await page.getByText("Checkpoint reached").first().waitFor();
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

export async function scenario({ page, virtual, home, compact }) {
	const session = await openSession(page);
	const editor = page.locator("[contenteditable=true]:visible").first();
	const send = async (s) => {
		await editor.fill(s);
		await editor.press("Enter");
	};
	const conversation = virtual ? page.locator("[data-virtual-chat]") : page;
	const see = (s) => conversation.getByText(s).first().waitFor();
	await start(page, editor, virtual);
	await send("Start waiting");
	await see("Waiting for input");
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
	if (virtual) await selectVirtual(page);
	await see("Waiting for input");
	await send("Additional input");
	await page.getByText("Additional input").first().waitFor();
	await writeFile(join(home, "release-input"), "");
	await see("Followup received");
	await send("Interrupt this");
	await see("Waiting for stop");
	await page.reload();
	await session.click();
	if (virtual) await selectVirtual(page);
	await see("Waiting for stop");
	await page.getByRole("button", { name: /Stop/i }).first().click();
	await send("Continue after stop");
	await see("Resumed loop");
	await send("Launch a child");
	await see("Child started");
	await writeFile(join(home, "release-child"), "");
	await see("Child finished");
	await send("/compact");
	if (compact) {
		await see(/Compacted \d+/);
		await send("After compaction");
	}
	await see("Loop complete");
}
