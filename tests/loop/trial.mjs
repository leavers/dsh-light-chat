import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { canonicalize } from "./checks.mjs";

const profile = process.env.VIRTUAL_PROFILE ? await import(process.env.VIRTUAL_PROFILE) : null;
export const compact = profile?.compact !== false;

async function prepare(home, virtual, leaf) {
	const modules = join(home, "node_modules");
	await mkdir(modules);
	await mkdir(join(home, "main"));
	await writeFile(join(home, "main", "seed.txt"), "Known result");
	await symlink(new URL("./fixture", import.meta.url), join(modules, "local-loop"));
	let overlay = "- insert:\n    - id: local-loop\n      name: local-loop\n";
	if (profile) overlay += `${await profile.prepare(home)}\n`;
	if (leaf) {
		const fixture = new URL("../native/fixture/", import.meta.url);
		await symlink(fixture, join(modules, "light-chat-slot-test"));
		overlay += await readFile(new URL("cordis.patch.yml", fixture), "utf8");
	}
	if (virtual) {
		const plugin = resolve(process.env.VIRTUAL_PACKAGE || process.cwd());
		await symlink(plugin, join(modules, "dsh-light-chat"));
		overlay += await readFile(join(plugin, "cordis.patch.yml"), "utf8");
	}
	await writeFile(join(home, "overlay.yml"), overlay);
}

async function boot(home) {
	const cli = process.env.DSH_INSTALL_DIR;
	assert(cli, "Set DSH_INSTALL_DIR to the DSH CLI package");
	const { version } = JSON.parse(await readFile(join(cli, "package.json"), "utf8"));
	const address = ["--host", "127.0.0.1", "--port", "0"];
	const child = spawn(
		process.execPath,
		[join(cli, "lib/bin.js"), "web", "--patch", join(home, "overlay.yml"), ...address, "--no-open"],
		{
			cwd: home,
			env: { HOME: home, PATH: process.env.PATH, DSH_HOME: join(home, ".dsh") },
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	const closed = once(child, "close");
	let log = "";
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (chunk) => {
			log += chunk;
		});
	async function ready() {
		const end = Date.now() + 25000;
		while (child.exitCode === null && Date.now() < end && !log.includes("LOOP FAILED")) {
			const url = log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0];
			if (url && log.includes("LOOP READY")) return url;
			await delay(50);
		}
		throw new Error(log.replace(/\?token=\S+/g, "").slice(-2000));
	}
	async function stop() {
		child.kill("SIGTERM");
		const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
		try {
			await closed;
		} finally {
			clearTimeout(timer);
		}
	}
	return { ready, stop, version };
}

async function drive({ home, virtual, url, scenario, chat, version }) {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH,
		env: { HOME: home, PATH: process.env.PATH },
	});
	try {
		const page = await browser.newPage({ locale: "en-US", timezoneId: "UTC" });
		page.setDefaultTimeout(12000);
		const errors = [];
		page.on("console", (e) => {
			if (e.type() === "error" && /(?:Type|Reference|Range)Error:/.test(e.text()))
				errors.push(e.text().split("\n")[0]);
		});
		page.on("pageerror", (e) => errors.push(e.message));
		await page.route("**/*", (route) =>
			new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort(),
		);
		await page.goto(url);
		assert.equal(await page.evaluate(() => window.__DSH_BOOT__?.release?.version), version);
		try {
			await scenario({ home, page, virtual, compact, chat });
		} catch (error) {
			if (errors.length) throw new AggregateError([error, ...errors], error.message);
			throw error;
		}
		assert.deepEqual(errors, []);
	} finally {
		await browser.close();
	}
}

export async function trial(virtual, scenario, { leaf = false } = {}) {
	const home = await mkdtemp(join(await realpath(tmpdir()), "dsh-loop-"));
	let host;
	try {
		await prepare(home, virtual, leaf);
		host = await boot(home);
		const url = (await host.ready()) + (leaf ? "#slot-test-auto" : "");
		const chat = [];
		await drive({ home, virtual, url, scenario, chat, version: host.version });
		await writeFile(join(home, "done"), "");
		const end = Date.now() + 3000;
		while (!existsSync(join(home, "events")) && Date.now() < end) await delay(50);
		const events = JSON.parse(await readFile(join(home, "events"), "utf8"));
		const requests = (await readFile(join(home, "trace"), "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		const files = {};
		const dir = join(home, "main");
		for (const path of await readdir(dir)) files[path] = await readFile(join(dir, path), "utf8");
		return {
			...canonicalize({ requests, events, files, chat }, home, new URL(url).origin),
			version: host.version,
		};
	} finally {
		await host?.stop();
		assert.equal(await realpath(home), home);
		await rm(home, { recursive: true });
	}
}
