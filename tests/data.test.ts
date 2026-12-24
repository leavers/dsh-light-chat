import assert from "node:assert/strict";
import test from "node:test";
import { type Chat, project } from "../src/data/project.ts";

function node(key: string, kind: string, data: unknown) {
	return Object.freeze({
		key,
		kind,
		data,
		visibility: "visible" as const,
		location: { kind: "step", turn: { turn: 7 }, step: { step: 3 } },
	});
}

function snapshot(...items: ReturnType<typeof node>[]) {
	return {
		order: items.map((item) => item.key),
		nodes: new Map(items.map((item) => [item.key, item])),
	} satisfies Chat;
}

const text = (text: string) => ({ type: "text", text });

test("a broken display payload degrades only its own card and does not expose its fields", () => {
	const rows = project(
		snapshot(
			node("first", "user", { content: [text("ready")] }),
			node("bad", "tool-call", { root: { callId: "id", argsRaw: "private" } }),
			node("retry", "model-retry", { attempts: null }),
			node("summary", "compaction", null),
			node("unknown", "unknown", { type: { text: "private" } }),
			node("last", "user", { content: [text("still here")] }),
		),
	);
	assert.deepEqual(
		rows.map((r) => [r.kind, r.text]),
		[
			["user", "ready"],
			["other", "tool-call"],
			["other", "model-retry"],
			["other", "compaction"],
			["other", "unknown"],
			["user", "still here"],
		],
	);
});

test("a malformed lazy tool result cannot interrupt full-text search", () => {
	const root = { name: "read", callId: "file", content: [null], subCalls: [] };
	const [tool] = project(snapshot(node("result", "tool-call", { root })));
	assert.equal(tool.text, "read");
	assert.equal(tool.images, undefined);
});

test("a session selected immediately after reload has no published chat yet", () => {
	assert.deepEqual(project(undefined), []);
	assert.equal(project(snapshot(node("u", "user", { content: [text("ready")] })))[0].text, "ready");
});

test("read visible messages in display order from the live store, retaining unchanged rows", () => {
	const first = node("u", "user", { content: [text("hello")] });
	const next = node("s", "steering", { content: [text("wait")] });
	const secret = {
		...node("private", "user", {}),
		visibility: "hidden" as const,
		get data() {
			throw Error("hidden content read");
		},
	};
	const nodes = new Map<string, typeof first | typeof secret>([
		["s", next],
		["private", secret],
		["u", first],
	]);
	const chat = { order: ["u", "missing", "private", "s"], nodes };
	const rows = project(chat);
	assert.deepEqual(
		rows.map(({ key, kind, text, turn, step }) => [key, kind, text, turn, step]),
		[
			["u", "user", "hello", 7, 3],
			["s", "user", "wait", 7, 3],
		],
	);
	nodes.set("s", node("s", "steering", { content: [text("go")] }));
	const after = project({ ...chat });
	assert.equal(after[0], rows[0]);
	assert.equal(after[1].key, rows[1].key);
	assert.equal(after[1].text, "go");
	assert.equal(rows[1].text, "wait");
});

test("split streaming reasoning from the answer without duplicating final blocks, controls or tool arguments", () => {
	const blocks = [
		{ kind: "reasoning", text: "plan" },
		{ kind: "text", text: "first" },
		{ kind: "text", text: " half" },
		{ kind: "tool-call", argsRaw: "hidden arguments" },
		{ kind: "other", block: { text: "internal" } },
		{ kind: "reasoning", text: "more" },
		{ kind: "text", text: "last" },
	];
	const stream = node("a", "assistant-step", { status: "running", blocks: blocks.slice(0, 2) });
	const done = node("a", "assistant-step", { status: "settled", blocks, finalNode: { blocks } });
	const live = project(snapshot(stream));
	const rows = project(
		snapshot(done, node("t", "turn-tail", { closing: done.data }), node("p", "turn-process", {})),
	);
	assert.deepEqual(
		rows.map((row) => [row.kind, row.text]),
		[
			["thinking", "plan"],
			["assistant", "first half"],
			["thinking", "more"],
			["assistant", "last"],
		],
	);
	assert.deepEqual(
		live.map((row) => row.key),
		rows.slice(0, 2).map((row) => row.key),
	);
	assert.equal(new Set(rows.map((row) => row.key)).size, 4);
	assert.ok(live.every((row) => row.running));
	assert.ok(rows.every((row) => !row.running));
});

test("copy full requests and results lazily, preserving nested call order and failure details", () => {
	let reads = 0;
	const output = "abc\n".repeat(10_000);
	const request = '{ "description": "Check sample 9 file 0", "command": "ls" }';
	const error = {
		kind: "tool-result",
		name: "read",
		callId: "child",
		call: { argsRaw: '{"file":"no"}' },
		isError: true,
		error: { name: "Failure", code: "ENOENT", reason: "file missing" },
		content: [text("unavailable")],
		subCalls: [],
	};
	const started = {
		phase: "start",
		name: "run_code",
		argsRaw: request,
		callId: "main",
		subCalls: [error, { phase: "start", name: "next", argsRaw: "{}", callId: "next", subCalls: [] }],
	};
	const done = {
		kind: "tool-result",
		name: "run_code",
		call: { argsRaw: request },
		callId: "main",
		subCalls: [error],
		content: [
			{
				type: "text",
				get text() {
					reads++;
					return output;
				},
			},
		],
		meta: { private: "secret" },
	};
	const tool = (root: unknown) => node("tool", "tool-call", { root });
	const running = project(snapshot(tool(started)));
	const chat = snapshot(tool(done));
	const rows = project(chat);
	assert.equal(rows.length, 2);
	assert.equal(reads, 0);
	assert.equal(running[0].running, true);
	assert.equal(running[2].title, "next");
	assert.deepEqual(
		rows.map((row) => row.key),
		running.slice(0, 2).map((row) => row.key),
	);
	assert.equal(rows[0].kind, "tool");
	assert.match(rows[0].title, /run_code.*Check sample 9 file 0/);
	assert.ok(rows[0].text.includes(request));
	assert.ok(rows[0].text.endsWith(output));
	assert.ok(!rows[0].text.includes("secret"));
	assert.equal(project(chat)[0].text, rows[0].text);
	assert.equal(reads, 1);
	assert.equal(rows[1], running[1]);
	assert.equal(rows[1].kind, "error");
	assert.match(rows[1].text, /\{"file":"no"\}/);
	assert.match(rows[1].text, /ENOENT.*file missing/);
	assert.match(rows[1].text, /unavailable/);
});

test("retain command output, compaction counts, provider errors and notices without checkpoint or source payloads", () => {
	const command = { name: "compact", args: "  now", outcome: { kind: "success", text: "Compacted 5 items" } };
	const compaction = {
		kind: "compaction",
		shadowedItemCount: 5,
		shadowedTokenCount: 5200,
		content: [text("internal")],
	};
	const retry = {
		retry: 2,
		provider: "test",
		failure: { message: "timeout", code: "PROVIDER" },
		retryState: "scheduled",
	};
	const rows = project(
		snapshot(
			node("a", "assistant-step", {
				status: "settled",
				blocks: [{ kind: "text", text: "Checkpoint reached" }],
			}),
			node("c", "manual-compaction", { command, compaction }),
			node("b", "command", { name: "help", args: null, outcome: { kind: "error", text: "not available" } }),
			node("e", "turn-error", { code: "QUOTA", message: "limit" }),
			node("f", "model-retry", { attempts: [retry], current: retry }),
			node("n", "compaction", compaction),
			node("m", "context", { producer: { label: "note" }, source: "internal", content: [text("remember")] }),
			node("o", "unknown", { type: "test/extension", data: "internal" }),
			node("q", "system-prompt", { text: "internal" }),
		),
	);
	assert.equal(rows[0].text, "Checkpoint reached");
	assert.match(rows[1].text, /\/compact {2}now\nCompacted 5 items/);
	assert.equal(rows[2].kind, "error");
	assert.equal(rows[2].text, "/help\nnot available");
	assert.equal(rows[3].kind, "error");
	assert.match(rows[3].text, /QUOTA.*limit/);
	assert.equal(rows[4].running, true);
	assert.match(rows[4].text, /timeout/);
	assert.match(rows[5].text, /5.*5200/);
	assert.equal(rows[6].text, "remember");
	assert.equal(rows[7].text, "test/extension");
	assert.equal(rows[7].title, "test/extension");
	assert.ok(!JSON.stringify(rows).includes("internal"));
});

test("list tool availability changes without copying developer definitions", () => {
	const content = [
		{ type: "tool-addition", toolName: "read", tool: { description: "hidden" } },
		{ type: "tool-removal", toolName: "edit" },
	];
	const [row] = project(snapshot(node("context", "context", { content, producer: { label: null } })));
	assert.equal(row.text, "+ read\n- edit");
});

test("read argument prefixes during preparation and preserve the title and key as dispatch starts", () => {
	let description = "Check";
	const args = {
		textPrefix: (key: string, limit: number) =>
			key === "description" ? description.slice(0, limit) : undefined,
	};
	const root = { phase: "preparing", name: "read", callId: "tool", subCalls: [], args };
	const [first] = project(snapshot(node("t", "tool-call", { root })));
	description = "Check sample 2 file 0";
	const [second] = project(snapshot(node("t", "tool-call", { root: { ...root } })));
	assert.equal(first.title, "read · Check");
	assert.equal(second.title, "read · Check sample 2 file 0");
	assert.equal(first.key, second.key);
	const [dispatched] = project(
		snapshot(
			node("t", "tool-call", {
				root: { ...root, phase: "start", argsRaw: '{"description":"Check sample 2 file 0"}' },
			}),
		),
	);
	assert.equal(second.title, dispatched.title);
	assert.equal(second.key, dispatched.key);
});

test("only pass raster metadata to the attachment loader, preserving media placeholders in order", () => {
	const safe = {
		attachmentId: "abc",
		mediaType: "image/png",
		width: 23,
		height: 45,
		bytes: 543,
		name: "photo.png",
	};
	const attachment = { ...safe, url: "private", data: "private" };
	const image = { type: "image", attachment };
	const file = { type: "file", attachment: { attachmentId: "private", name: "note.txt", bytes: 16 } };
	const unsupported = { type: "image", attachment: { ...safe, mediaType: "image/svg+xml", name: "private" } };
	const content = [
		text("before"),
		image,
		file,
		text("after"),
		unsupported,
		{ type: "extension", text: "private" },
	];
	const rows = project(
		snapshot(
			node("u", "user", { content }),
			node("a", "assistant-step", { status: "settled", blocks: [{ kind: "image", attachment }] }),
			node("t", "tool-call", {
				root: { kind: "tool-result", name: "read", call: null, callId: "id", content, subCalls: [] },
			}),
		),
	);
	assert.equal(rows.length, 3);
	for (const row of rows) assert.deepEqual(row.images, [safe]);
	assert.match(rows[0].text, /before.*photo\.png.*23.*45.*note\.txt.*16.*after/s);
	assert.ok(!JSON.stringify(rows).includes("private"));
});

test("show a registered extension by name without reading its opaque fields", () => {
	const visible = {
		...node("c", "sample/card", {}),
		get data() {
			throw Error("opaque extension data read");
		},
	};
	const entries = project(snapshot(visible));
	assert.equal(entries[0].kind, "other");
	assert.equal(entries[0].title, "sample/card");
	assert.equal(entries[0].text, "sample/card");
});
test("a replacement with the same key and a different anchor gets a distinct display identity", () => {
	const base = node("c", "user", { content: [text("value")] });
	const read = (anchorSeq: number) => {
		const replacement = { ...base, anchorSeq };
		return project(snapshot(replacement))[0].key;
	};
	assert.notEqual(read(12), read(13));
});
