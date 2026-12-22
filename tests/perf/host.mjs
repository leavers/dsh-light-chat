import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export function absolute(path, name) {
	if (!path || !isAbsolute(path)) throw Error(`Set ${name} to an absolute path`);
	return realpathSync(path);
}

function mount(home, dir) {
	const { name } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	if (!/^(@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw Error("Invalid package name");
	const dest = join(home, "node_modules", name);
	mkdirSync(dirname(dest), { recursive: true });
	symlinkSync(dir, dest);
}

async function prepare({ home, bundle, profile }) {
	mkdirSync(join(home, "main"));
	mount(home, fileURLToPath(new URL("./fixture", import.meta.url)));
	const patches = [];
	if (profile) {
		const module = await import(pathToFileURL(absolute(profile, "VIRTUAL_PROFILE")));
		patches.push(await module.prepare(home));
	}
	if (bundle) {
		const dir = absolute(bundle, "VIRTUAL_PACKAGE");
		mount(home, dir);
		patches.push(readFileSync(join(dir, "cordis.patch.yml"), "utf8"));
	}
	patches.push("- insert:\n    - id: perf-fixture\n      name: perf-fixture\n");
	writeFileSync(join(home, "overlay.yml"), patches.join("\n"));
}

export function environment(home) {
	return { HOME: home, PATH: process.env.PATH, LANG: "en_US.UTF-8", TMPDIR: home };
}

// Keep the DBus/Mutter tree and the temporary DSH process in owned groups.
export function launch(trial, cmd, args, env) {
	const child = spawn(cmd, args, { env, cwd: trial.home, detached: true });
	const closed = new Promise((resolve) => child.once("close", resolve));
	child.once("error", (e) => trial.controller.abort(e));
	child.once("exit", (code) => trial.controller.abort(Error(`${cmd} exited (${code})`)));
	const kill = (signal) => {
		if (!child.pid) return;
		try {
			process.kill(-child.pid, signal);
		} catch (e) {
			if (e.code !== "ESRCH") throw e;
		}
	};
	trial.cleanups.push(async () => {
		kill("SIGTERM");
		const timer = setTimeout(() => kill("SIGKILL"), 4000);
		await closed;
		clearTimeout(timer);
		kill("SIGKILL");
	});
	return child;
}

export async function until(trial, fn, ms = 30000) {
	const deadline = Date.now() + ms;
	const { signal } = trial.controller;
	while (Date.now() < deadline) {
		signal.throwIfAborted();
		const result = await fn();
		if (result) return result;
		await wait(50, undefined, { signal });
	}
	throw Error(`Timed out waiting for ${fn.name} after ${ms}ms`);
}

export async function start(trial) {
	const { home, config } = trial;
	const install = absolute(process.env.DSH_INSTALL_DIR, "DSH_INSTALL_DIR");
	await prepare(trial);
	trial.controller.signal.throwIfAborted();
	const child = launch(
		trial,
		process.execPath,
		[
			join(install, "lib/bin.js"),
			"web",
			"--patch",
			join(home, "overlay.yml"),
			"--host",
			"127.0.0.1",
			"--port",
			"0",
			"--no-open",
		],
		{
			...environment(home),
			DSH_HOME: join(home, ".dsh"),
			PERF_TRIAL: JSON.stringify(config),
		},
	);
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (chunk) => {
			trial.log = (trial.log + chunk).slice(-8192);
			if (trial.log.includes("PERF_FAILED")) trial.controller.abort(Error("Fixture failed"));
		});
	const url = await until(trial, function address() {
		return trial.log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0];
	});
	writeFileSync(join(home, "run"), "");
	await until(
		trial,
		function seeded() {
			return trial.log.includes("PERF_SEEDED");
		},
		60000,
	);
	return url;
}
