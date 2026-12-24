import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

/** Resolve a required absolute path for an external test resource. */
export function absolute(path, name) {
	if (!path || !isAbsolute(path)) throw Error(`Set ${name} to an absolute path`);
	return realpathSync(path);
}

/** Link a package directory into the isolated home and return its package name. */
export function mount(home, dir) {
	const { name } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	if (!/^(@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw Error("Invalid package name");
	const dest = join(home, "node_modules", name);
	mkdirSync(dirname(dest), { recursive: true });
	symlinkSync(dir, dest);
	return name;
}

/** Create the isolated workspace layout shared by the DSH test hosts. */
export function prepareHome(home) {
	mkdirSync(join(home, "main"), { recursive: true });
}

/** Write the single overlay consumed by `dsh web --patch`. */
export function writeOverlay(home, patches) {
	writeFileSync(join(home, "overlay.yml"), patches.filter(Boolean).join("\n"));
}

export function environment(home, extra = {}) {
	return { HOME: home, PATH: process.env.PATH, LANG: "en_US.UTF-8", TMPDIR: home, ...extra };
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

/** The first web URL printed by a DSH host, including its access token. */
export function urlIn(log) {
	return log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0];
}

/** Spawn `dsh web` against the home's overlay and stream its output to the caller. */
export function spawnWeb(trial, install, env, onOutput) {
	const child = launch(
		trial,
		process.execPath,
		[
			join(install, "lib/bin.js"),
			"web",
			"--patch",
			join(trial.home, "overlay.yml"),
			"--host",
			"127.0.0.1",
			"--port",
			"0",
			"--no-open",
		],
		env,
	);
	for (const stream of [child.stdout, child.stderr]) stream.on("data", onOutput);
	return child;
}
