import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { canonicalize, compare, verify } from "./checks.mjs";

function sample() {
	const home = `/tmp/loop-${randomUUID()}`;
	const callId = "read-one";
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

test("Removing the middle Chat row reports the first shift and two sanitized samples", () => {
	const rows = ["accepted", "denied", "choose"].map((callId) => ({
		kind: "tool-call",
		callId,
		turn: 2,
		step: 3,
		content: [{ text: "do not dump raw text" }],
	}));
	const expected = { chat: [{ target: { text: "Checkpoint reached" }, rows }] };
	const actual = structuredClone(expected);
	actual.chat[0].rows.splice(1, 1);
	assert.throws(
		() => compare(actual, expected),
		(error) => {
			assert.match(error.message, /native.chat.0.rows.1.callId/);
			assert.match(
				error.message,
				/Checkpoint reached.*"row":2.*"expected":\{.*"callId":"denied".*"actual":\{.*"callId":"choose"/,
			);
			assert.doesNotMatch(error.message, /do not dump/);
			return true;
		},
	);
});

test("Broken baseline retains the first missing event and the next actual event before A/B starts", () => {
	const data = { callId: "choose", name: "ask_user_question", arguments: "private arguments" };
	assert.throws(
		() => verify({ events: [{ type: "tool/call", data }], version: "0.4.0-alpha.1" }),
		(error) => {
			assert.match(error.message, /native.events.0.*read-one.*choose/);
			assert.doesNotMatch(error.message, /private arguments/);
			return true;
		},
	);
});

test("An incomplete native baseline emits a safe sample even when verification cannot read it", () => {
	assert.throws(
		() => verify({ events: [{ data: { text: "private body" } }], version: "0.4.0-alpha.1" }),
		(error) => {
			assert.match(error.message, /native.events.*digest/);
			assert.doesNotMatch(error.message, /private body/);
			return true;
		},
	);
});

test("UUIDs in tool definitions and business fields stay literal", () => {
	const projectId = randomUUID();
	const business = { id: randomUUID(), projectId: randomUUID(), sourceCommandId: "cmd-12345678-fixture" };
	const trace = {
		requests: [
			{
				messages: [{ role: "assistant", content: [{ type: "tool-call", arguments: business }] }],
				tools: [{ inputSchema: { default: { projectId } } }],
				toolHistory: [{ arguments: business }],
			},
		],
		events: [{ type: "tool/call", data: { args: business } }],
		files: { id: randomUUID() },
	};
	const changed = structuredClone(trace);
	changed.requests[0].tools[0].inputSchema.default.projectId = randomUUID();
	assert.throws(
		() => compare(canonicalize(changed), canonicalize(trace)),
		/tools.0.inputSchema.default.projectId/,
	);
	assert.deepEqual(canonicalize(trace), trace);
});

test("Tool history update IDs follow their message but never alter nested data", () => {
	const id = randomUUID();
	const update = { messageId: id, arguments: { messageId: randomUUID() } };
	const trace = { requests: [{ messages: [{ role: "assistant", id }], toolHistory: { updates: [update] } }] };
	const [request] = canonicalize(trace).requests;
	assert.equal(request.toolHistory.updates[0].messageId, request.messages[0].id);
	assert.deepEqual(request.toolHistory.updates[0].arguments, update.arguments);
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
