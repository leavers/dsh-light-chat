import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import {
	absolute,
	environment,
	mount,
	prepareHome,
	spawnWeb,
	until,
	urlIn,
	writeOverlay,
} from "../support/host.mjs";
import { canonicalize } from "./checks.mjs";

const profile = process.env.VIRTUAL_PROFILE ? await import(process.env.VIRTUAL_PROFILE) : null;
export const compact = profile?.compact !== false;

async function prepare(home, virtual) {
	prepareHome(home);
	await writeFile(join(home, "main", "seed.txt"), "Known result");
	mount(home, fileURLToPath(new URL("./fixture", import.meta.url)));
	const patches = ["- insert:\n    - id: local-loop\n      name: local-loop\n"];
	if (profile) patches.push(await profile.prepare(home));
	if (virtual) {
		const plugin = resolve(process.env.VIRTUAL_PACKAGE || process.cwd());
		mount(home, plugin);
		patches.push(await readFile(join(plugin, "cordis.patch.yml"), "utf8"));
	}
	writeOverlay(home, patches);
}

async function boot(trial) {
	const install = absolute(process.env.DSH_INSTALL_DIR, "DSH_INSTALL_DIR");
	const { version } = JSON.parse(await readFile(join(install, "package.json"), "utf8"));
	spawnWeb(trial, install, environment(trial.home, { DSH_HOME: join(trial.home, ".dsh") }), (chunk) => {
		trial.log = (trial.log + chunk).slice(-8192);
	});
	async function ready() {
		try {
			return await until(
				trial,
				function loopReady() {
					if (trial.log.includes("LOOP FAILED")) throw Error("Loop fixture failed");
					const url = urlIn(trial.log);
					return url && trial.log.includes("LOOP READY") ? url : undefined;
				},
				25000,
			);
		} catch {
			throw new Error(trial.log.replace(/\?token=\S+/g, "").slice(-2000));
		}
	}
	return { ready, version };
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

export async function trial(virtual, scenario) {
	const home = await mkdtemp(join(await realpath(tmpdir()), "dsh-loop-"));
	const context = { home, log: "", controller: new AbortController(), cleanups: [] };
	let result;
	let failure;
	try {
		await prepare(home, virtual);
		const host = await boot(context);
		const url = await host.ready();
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
		result = {
			...canonicalize({ requests, events, files, chat }, home, new URL(url).origin),
			version: host.version,
		};
	} catch (error) {
		failure = error;
	}
	const results = await Promise.allSettled(context.cleanups.splice(0).map((cleanup) => cleanup()));
	assert.equal(await realpath(home), home);
	await rm(home, { recursive: true });
	if (failure) throw failure;
	for (const cleanup of results) if (cleanup.status === "rejected") throw cleanup.reason;
	return result;
}
