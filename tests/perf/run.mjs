import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chrome, gtk } from "./browser.mjs";
import { start, until } from "./host.mjs";
import { editDraft, install } from "./probe.mjs";
import { check, report } from "./report.mjs";

function integer(env, name, fallback, min = 1) {
	const n = Number(env[name] ?? fallback);
	if (!Number.isSafeInteger(n) || n < min) throw Error(`${name} must be an integer >= ${min}`);
	return n;
}

function configuration(env) {
	const soak = integer(env, "SOAK_SECONDS", 0, 0);
	const base = integer(env, "BASE", 80, 0);
	const active = integer(env, "ACTIVE", 0, 0);
	if (active > base) throw Error("ACTIVE must not exceed BASE");
	return {
		base,
		active,
		soak,
		count: integer(env, "COUNT", soak ? 10 : 40),
		delay: integer(env, "DELAY", soak ? 6000 : 105),
		batches: integer(env, "BATCH", 2),
		lines: integer(env, "LINES", 100),
		virtual: !!env.VIRTUAL_PACKAGE,
		gtk: env.GTK === "1",
		profile: !!env.VIRTUAL_PROFILE,
		check: env.CHECK === "1",
	};
}

async function interact(trial, top) {
	const { driver, config } = trial;
	const edit = (action) => driver.eval(`(${editDraft})("${action}")`);
	await wait(Math.min(300, config.delay / 2));
	const start = performance.now();
	await edit("type");
	await until(
		trial,
		function draftEntered() {
			return edit("entered");
		},
		5000,
	);
	const inputMs = Math.ceil(performance.now() - start);
	await wait(150);
	const scrolledPx = await edit(top ? "top" : "scroll");
	await wait(Math.min(config.delay, 1000));
	await edit("return");
	await driver.clearDraft();
	await until(
		trial,
		function draftCleared() {
			return edit("empty");
		},
		5000,
	);
	return { inputMs, scrolledPx, top };
}

async function batch(trial, i, stop) {
	const { home, driver, config } = trial;
	await wait(600);
	const initial = await driver.eval("perfTrial.measure()");
	console.log(JSON.stringify({ initial, batch: i }));
	// The fixture polls for existence. Publish the complete deadline in one rename.
	const signal = join(home, `go${i}`);
	writeFileSync(`${signal}.tmp`, String(stop));
	renameSync(`${signal}.tmp`, signal);
	const interaction = config.soak ? await interact(trial, (i + 1) % 5 === 0) : undefined;
	const done = join(home, `ok${i}`);
	await until(
		trial,
		function batchEnd() {
			return existsSync(done);
		},
		config.delay * config.count * 2 + 30000,
	);
	await wait(700);
	const reading = await driver.eval("perfTrial.measure()");
	const { expected, elapsed } = JSON.parse(readFileSync(done, "utf8"));
	const live = report(reading, expected);
	console.log(JSON.stringify({ live, batch: i, elapsed, interaction, ...(await driver.resources()) }));
	return live;
}

async function run(trial) {
	const { config } = trial;
	const url = await start(trial);
	trial.controller.signal.throwIfAborted();
	const driver = await (config.gtk ? gtk : chrome)(trial, url);
	trial.driver = driver;
	console.log(JSON.stringify({ config, version: driver.version }));
	await driver.eval(`(${install})(${config.virtual})`);
	await until(trial, async function view() {
		return driver.eval("perfTrial.ready()");
	});
	const stop = config.soak ? Date.now() + config.soak * 1000 : Number.MAX_SAFE_INTEGER;
	let live;
	for (let i = 0; config.soak ? Date.now() + 600 < stop : i < config.batches; i++)
		live = await batch(trial, i, stop);
	trial.controller.signal.throwIfAborted();
	if (config.check) check(live);
	return live;
}

async function cleanup({ home, cleanups }) {
	const results = await Promise.allSettled(cleanups.map(async (fn) => fn()));
	if (home.startsWith("/tmp/dsh-perf-") && realpathSync(home) === home)
		rmSync(home, { recursive: true, force: true, maxRetries: 3 });
	for (const result of results) if (result.status === "rejected") throw result.reason;
}

export async function benchmark(env) {
	const config = configuration(env);
	const home = mkdtempSync("/tmp/dsh-perf-");
	const controller = new AbortController();
	const trial = {
		config,
		home,
		controller,
		cleanups: [],
		log: "",
		bundle: env.VIRTUAL_PACKAGE,
		profile: env.VIRTUAL_PROFILE,
	};
	const abort = (signal) => controller.abort(Error(signal));
	for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, abort);
	const timeout = setTimeout(
		() => controller.abort(Error("Trial timed out")),
		120000 + (config.soak ? config.soak * 1000 : config.batches * (config.count * config.delay * 2 + 30000)),
	);
	try {
		const interrupted = new Promise((_, reject) =>
			controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }),
		);
		return await Promise.race([run(trial), interrupted]);
	} catch (error) {
		const detail = controller.signal.reason ?? error;
		throw Error(`${detail.stack}\n${trial.log.slice(-600)}`.replace(/\?token=\S+/g, "[redacted]"));
	} finally {
		clearTimeout(timeout);
		await cleanup(trial);
		for (const signal of ["SIGINT", "SIGTERM"]) process.off(signal, abort);
	}
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await benchmark(process.env);
