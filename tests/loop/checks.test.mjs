import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { canonicalize, compare } from "./checks.mjs";

function sample() {
	const home = `/tmp/loop-${randomUUID()}`;
	const callId = randomUUID();
	const request = {
		messages: [
			{ role: "system", content: home },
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
