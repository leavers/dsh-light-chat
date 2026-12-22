import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { canonicalize, compare } from "./checks.mjs";

function sample() {
	const home = `/tmp/loop-${randomUUID()}`;
	const callId = randomUUID();
	const request = {
		messages: [
			{ role: "system", content: "system instructions" },
			{ role: "assistant", id: randomUUID(), callId },
			{ role: "tool", toolCallId: callId, content: "result" },
		],
		toolHistory: [{ callId, arguments: "{}" }],
		tools: [{ name: "read" }],
	};
	return canonicalize(
		{ requests: [request], files: { "accepted.txt": "accepted" } },
		home,
		"http://localhost",
	);
}

test("Quoted reminders, paths and URLs in payloads must remain byte-for-byte comparable", () => {
	const home = "/tmp/dsh-loop-synthetic";
	const origin = "http://127.0.0.1:3210";
	const text = `<system-reminder>\nTime sampled while preparing turn 1, step 1: 2026-12-22T12:34:56+08:00[Asia/Shanghai]\nElapsed since the preceding request: 2s.\nCurrent working directory: "${home}/main".\nCurrent DeepSeek Harness Web GUI URL: "${origin}".\n</system-reminder>`;
	for (const [role, kind] of [
		["user", "user"],
		["assistant", "model"],
		["tool", "tool"],
		["system", "system-prompt"],
	]) {
		const message = { role, source: { kind }, content: [{ type: "text", text }] };
		const trace = {
			requests: [{ messages: [message] }],
			files: { body: text },
			events: [{ data: { message } }],
		};
		assert.deepEqual(canonicalize(structuredClone(trace), home, origin), trace, role);
	}
});

test("Only the generated tool path header changes, even when file content quotes the header", () => {
	const path = "<path>/tmp/home/main/seed.txt</path>";
	const message = {
		role: "tool",
		toolCallId: "read-one",
		source: { kind: "tool", callId: "read-one" },
		content: [{ type: "text", text: `${path}\n${path}` }],
	};
	const trace = canonicalize({ requests: [{ messages: [message] }] }, "/tmp/home", "http://localhost");
	assert.equal(trace.requests[0].messages[0].content[0].text, `<path>$HOME/main/seed.txt</path>\n${path}`);
});

test("First Chat difference includes its checkpoint, row and both synthetic values", () => {
	const expected = {
		chat: [{ rows: [{ turn: 2, step: 3, callId: "accepted", content: [{ text: "ok" }] }] }],
	};
	const actual = structuredClone(expected);
	actual.chat[0].rows[0].step = 4;
	actual.chat[0].rows[0].content[0].text = "changed";
	assert.throws(() => compare(actual, expected), /native.chat.0.rows.0.step.*3.*4/);
});

test("Fresh run IDs compare equal, while reordered messages, broken call links and changed payloads fail", () => {
	const expected = sample();
	compare(sample(), expected);
	for (const mutate of [
		(r) => r.messages.reverse(),
		(r) => {
			r.messages[2].toolCallId = "different";
		},
		(r) => {
			r.messages[0].content = "changed";
		},
		(r) => {
			r.messages[2].content = "changed";
		},
		(r) => {
			r.toolHistory[0].arguments = "changed";
		},
		(r) => r.tools.pop(),
	]) {
		const changed = sample();
		mutate(changed.requests[0]);
		assert.throws(() => compare(changed, expected), assert.AssertionError);
	}
});
