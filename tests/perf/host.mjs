import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	absolute,
	environment,
	launch,
	mount,
	prepareHome,
	spawnWeb,
	until,
	urlIn,
	writeOverlay,
} from "../support/host.mjs";

export { absolute, environment, launch, until };

async function prepare(trial) {
	const { home, bundle, profile } = trial;
	prepareHome(home);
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
	writeOverlay(home, patches);
}

export async function start(trial) {
	const { home, config } = trial;
	const install = absolute(process.env.DSH_INSTALL_DIR, "DSH_INSTALL_DIR");
	await prepare(trial);
	trial.controller.signal.throwIfAborted();
	spawnWeb(
		trial,
		install,
		environment(home, { DSH_HOME: join(home, ".dsh"), PERF_TRIAL: JSON.stringify(config) }),
		(chunk) => {
			trial.log = (trial.log + chunk).slice(-8192);
			if (trial.log.includes("PERF_FAILED")) trial.controller.abort(Error("Fixture failed"));
		},
	);
	const url = await until(trial, function address() {
		return urlIn(trial.log);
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
