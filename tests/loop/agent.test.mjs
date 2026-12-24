import { before, test } from "node:test";
import { compare, verify } from "./checks.mjs";
import { scenario } from "./scenario.mjs";
import { compact, trial } from "./trial.mjs";

let baseline;
before(async () => {
	baseline = await trial(null, scenario);
	verify(baseline, compact);
});

const variants = {
	defaults: {},
	"extras off": { off: true },
	"adaptive only": { adaptive: true },
	"all options": {
		overscan: 0,
		inner: 1,
		batchMs: 16,
		hiddenMs: 500,
		preview: 100,
		hud: true,
		adaptive: true,
		threshold: 10,
		idleFold: true,
		media: true,
		follow: true,
		offscreen: true,
		autoReturn: true,
	},
};
for (const [name, settings] of Object.entries(variants)) {
	test(`Chat and Light Chat send identical agent requests and produce identical effects (${name})`, async (t) => {
		t.diagnostic(
			compact
				? "Native baseline includes a compaction request and the next model context"
				: "Profile disables /compact. Native baseline sends the literal command and retains history.",
		);
		const candidate = await trial(settings, scenario);
		compare(candidate, baseline);
	});
}
