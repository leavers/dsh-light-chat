import { compare } from "./report.mjs";
import { benchmark } from "./run.mjs";

// Keep both CI samples on the same runner and ignore local profile/soak overrides.
const load = { BASE: 120, ACTIVE: 80, BATCH: 2, COUNT: 20, DELAY: 105 };
const baseline = await benchmark(load);
const virtual = await benchmark({ ...load, VIRTUAL_PACKAGE: process.env.VIRTUAL_PACKAGE || process.cwd() });
console.log(JSON.stringify({ baseline, virtual }));
compare(baseline, virtual);
