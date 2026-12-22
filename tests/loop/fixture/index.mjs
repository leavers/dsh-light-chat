import { once } from "node:events";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const inject = ["appReady", "agents", "workspaceRegistry", "llm", "agentPresets"];

export function apply(ctx) {
	const { HOME, DSH_HOME } = process.env;
	if (process.cwd() !== HOME || DSH_HOME !== join(HOME, ".dsh")) return;
	ctx.effect(() =>
		ctx.appReady.onReady(() => {
			setup(ctx).catch((error) => console.error("LOOP FAILED", error.stack));
		}),
	);
}

function* reply(block) {
	const index = 0;
	yield { type: "block-start", index, blockType: block.type };
	if (block.type === "text") yield { type: "text-delta", index, text: block.text };
	else
		yield { type: "tool-call-delta", index, id: block.id, name: block.name, argumentsDelta: block.arguments };
	yield { type: "block-end", index, block };
	yield { type: "finish", reason: { kind: block.type === "text" ? "stop" : "tool-calls" } };
}

const text = (text) => ({ type: "text", text });

function responses() {
	const call = (name, id, args) => ({ type: "tool-call", name, id, arguments: JSON.stringify(args) });
	const approval = (id) =>
		call("write", id, {
			file_path: `${id}.txt`,
			content: id,
			sandbox_permissions: "danger-full-access",
			justification: `Confirm ${id} fixture`,
		});
	return [
		text("Fixture ready"),
		call("read", "read-one", { file_path: "seed.txt" }),
		approval("accepted"),
		approval("denied"),
		call("ask_user_question", "choose", {
			questions: [
				{ id: "color", question: "Choose a color", options: [{ label: "Indigo" }, { label: "Amber" }] },
			],
		}),
		call("read", "missing", { file_path: "missing.txt" }),
		text("Checkpoint reached"),
		text("Waiting for input"),
		text("Followup received"),
		text("Waiting for stop"),
		text("Resumed loop"),
		call("subagent", "child", {
			name: "helper",
			description: "Test child",
			prompt: "Return the child result",
		}),
		text("Child started"),
		text("Child finished"),
		text("Loop complete"),
	];
}

function adapter(LlmAdapter) {
	const script = responses();
	async function* respond(block, signal) {
		for (const chunk of reply(block)) {
			yield chunk;
			if (chunk.type !== "text-delta") continue;
			if (block.text === "Waiting for input")
				while (!existsSync("release-input")) await delay(25, undefined, { signal });
			if (block.text === "Waiting for stop") {
				if (!signal.aborted) await once(signal, "abort");
				signal.throwIfAborted();
			}
		}
	}
	class Local extends LlmAdapter {
		async *stream(request) {
			if (request.sessionId === "other") return yield* reply(text("Other session ready"));
			if (request.purpose && request.purpose !== "compaction") return yield* reply(text("Loop scenario"));
			const { signal, ...options } = request;
			appendFileSync("trace", `${JSON.stringify(options)}\n`);
			if (request.purpose === "compaction") return yield* reply(text("Summary marker"));
			if (request.sessionId !== "loop") {
				while (!existsSync("release-child")) await delay(25, undefined, { signal });
				return yield* reply(text("Child result"));
			}
			return yield* respond(script.shift() ?? text("Unexpected request"), signal);
		}
	}
	return new Local();
}

async function setup(ctx) {
	const { LlmAdapter, createUserMessage } = createRequire(process.argv[1])("@deepseek-ai/dsh-llm");
	const agentOptions = { provider: "local-loop", model: "scripted" };
	ctx.llm.registerAdapter([agentOptions.provider], adapter(LlmAdapter));
	const cwd = join(process.cwd(), "main");
	const workspace = await ctx.workspaceRegistry.create(cwd, "Example");
	const { id: agentPreset } = await ctx.agentPresets.resolve();
	async function create(sessionId, title) {
		const { agent } = await ctx.agents.create({
			sessionId,
			meta: { cwd, agentPreset, title },
			agentOptions,
			setup: async (c) => {
				await ctx.agentPresets.mount(c, agentPreset);
			},
		});
		await workspace.attachSession(agent.id);
		agent.followup(createUserMessage({ source: { kind: "user" }, content: [text(title)] }));
		await agent.whenIdle();
		return agent;
	}
	await create("other", "Other session");
	const agent = await create("loop", "Loop scenario");
	console.log("LOOP READY");
	while (!existsSync("done")) await delay(30);
	await agent.whenIdle();
	const events = await agent.session.readEvents();
	const records = events
		.filter((e) => ["tool/call", "tool/result", "turn/end"].includes(e.type))
		.map(({ type, data }) => ({ type, data }));
	writeFileSync("events", JSON.stringify(records));
}
