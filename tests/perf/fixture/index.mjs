import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

export const inject = ["workspaceRegistry", "agents"];

export function apply(ctx) {
	if (!process.env.PERF_TRIAL || process.env.HOME !== process.cwd()) return;
	seed(ctx, JSON.parse(process.env.PERF_TRIAL)).catch((error) => console.error("PERF_FAILED", error));
}

const text = (value) => ({ type: "text", text: value });

// One model message, two calls, two results. Nothing is executed.
function stepEvents(session, st, n, { output, markdown, dense, mix }) {
	session.append("step/start", st);
	const names = ["read", "edit", "grep", "bash"];
	const content = [0, 1].map((i) => {
		const name = mix ? names[(n + i) % names.length] : "bash";
		const args =
			name === "read"
				? { file_path: `sample-${n}.txt` }
				: name === "edit"
					? { file_path: `sample-${n}.txt`, old_string: "old", new_string: `new-${n}` }
					: name === "grep"
						? { pattern: "sample", path: "main" }
						: { description: `Check sample ${n} file ${i}`, command: "true" };
		return { type: "tool-call", name, id: `c${n}-${i}`, arguments: JSON.stringify(args) };
	});
	const calls = [...content];
	if (mix) content.unshift({ type: "reasoning", text: `Reasoning sample ${n}: verify the sample output.` });
	if ((n === 77 || (mix && n === 2)) && markdown) content.unshift(text(markdown));
	else if (n % 7 === 0 && !dense)
		content.unshift(text(`Progress ${n} checking sample files and comparing the results.`));
	const message = {
		id: `a${n}`,
		role: "assistant",
		source: { kind: "model", model: "mock", provider: "local" },
		content,
	};
	session.append("assistant/message", { ...st, message, stream: [] }, { surfaceOp: "append" });
	for (const call of calls) {
		session.append("tool/call", { ...st, callId: call.id, name: call.name, arguments: call.arguments });
		const result = {
			role: "tool",
			source: { kind: "tool", callId: call.id },
			toolCallId: call.id,
			isError: false,
			id: `r${call.id}`,
			content: [text(output)],
		};
		session.append("tool/result", { ...st, message: result }, { surfaceOp: "append" });
	}
	session.append("step/end", st);
}

function history(session, { lines, markdown, dense, mix }) {
	const output = "sample result abcdefghijklmnopqrstuvwxyz 12345678\n".repeat(lines);
	let turn = 0,
		step = 0,
		n = 0;
	return {
		start() {
			turn++;
			step = 0;
			session.append("turn/start", { turn });
			session.append(
				"user/message",
				{
					id: `u${turn}`,
					role: "user",
					source: { kind: "user" },
					content: [text(`Benchmark question ${turn}`)],
				},
				{ surfaceOp: "append" },
			);
		},
		end() {
			session.append("turn/end", { turn, reason: { kind: "stop" } });
		},
		run() {
			stepEvents(session, { turn, step: ++step }, ++n, { output, markdown, dense, mix });
			return n;
		},
	};
}

async function seed(ctx, trial) {
	while (!existsSync("run")) await wait(50);
	const cwd = `${process.cwd()}/main`;
	const workspace = await ctx.workspaceRegistry.create(cwd, "Example");
	const { agent } = await ctx.agents.create({ sessionId: "test-session", meta: { cwd } });
	await workspace.attachSession(agent.session.id);
	const events = history(agent.session, trial);
	await preload(events, trial);
	console.log("PERF_SEEDED", events.run());
	for (let i = 0; trial.soak || i < trial.batches; i++) {
		while (!existsSync(`go${i}`)) await wait(30);
		const until = Number(readFileSync(`go${i}`, "utf8"));
		if (!Number.isSafeInteger(until) || until <= 0) throw Error("Invalid batch deadline");
		let expected;
		const start = Date.now();
		for (let j = 0; j < trial.count; j++) {
			expected = events.run();
			await wait(Math.max(1, Math.min(trial.delay, until - Date.now())));
			if (Date.now() >= until) break;
		}
		writeFileSync(`ok${i}.tmp`, JSON.stringify({ expected, elapsed: Date.now() - start }));
		renameSync(`ok${i}.tmp`, `ok${i}`);
		if (Date.now() >= until) return;
	}
}

async function preload(events, trial) {
	const past = trial.base - trial.active;
	const turnEvery = trial.turnEvery ?? 40;
	for (let i = 0; i < trial.base; i++) {
		if ((i < past && i % turnEvery === 0) || i === past) events.start();
		events.run();
		if (i < past && ((i + 1) % turnEvery === 0 || i + 1 === past)) events.end();
		if (i % 100 === 0) await wait(1);
	}
	if (!trial.active) events.start();
}
