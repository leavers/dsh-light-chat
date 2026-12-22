import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

export function canonicalize(trace, home, origin) {
	const ids = new Map();
	function stable(id) {
		if (!ids.has(id)) ids.set(id, ids.size);
		return `#${ids.get(id)}`;
	}
	return JSON.parse(
		JSON.stringify(trace, (key, value) => {
			if (typeof value !== "string") return value;
			if (/^(id|\w+Id)$/.test(key) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))
				return stable(value);
			if (key === "sourceCommandId") return value.replace(/^cmd-[a-f0-9]{8}(?=-)/, stable);
			return value
				.replaceAll(home, "$HOME")
				.replaceAll(origin, "$ORIGIN")
				.replace(/(Time sampled while preparing turn \d+, step \d+: )[0-9T:+-]+/g, "$1TIME")
				.replace(/(Elapsed since the preceding \w+: )[\ddhms ]+\./g, "$1TIME.");
		}),
	);
}

function verifyEvents(events) {
	const tools = events.filter((e) => e.type.startsWith("tool/"));
	const expected = [
		["read-one", "read", false],
		["accepted", "write", false],
		["denied", "write", true],
		["choose", "ask_user_question", false],
		["missing", "read", true],
		["child", "subagent", false],
	];
	assert.equal(tools.length, expected.length * 2);
	for (const [i, [id, name, isError]] of expected.entries()) {
		const call = tools[i * 2].data;
		const result = tools[i * 2 + 1].data;
		assert.deepEqual([call.callId, call.name], [id, name]);
		assert.deepEqual([result.message.toolCallId, result.message.isError], [id, isError]);
		assert.deepEqual([result.turn, result.step], [call.turn, call.step]);
	}
	const reasons = events
		.filter((e) => e.type === "turn/end" && e.data.reason.kind !== "completed")
		.map((e) => e.data.reason);
	assert.deepEqual(reasons, [{ kind: "aborted", reason: { kind: "user" } }]);
}

export function verify({ requests, events, files }, compact) {
	verifyEvents(events);
	assert.deepEqual(files, { "accepted.txt": "accepted", "seed.txt": "Known result" });
	assert.equal(requests.length, compact ? 17 : 16);
	const first = requests[0];
	assert.equal(first.messages[0].role, "system");
	assert.ok(first.tools.some((tool) => tool.name === "read"));
	assert.ok(first.toolHistory);
	const tool = (id) => requests[6].messages.find((m) => m.toolCallId === id).content[0].text;
	assert.match(tool("read-one"), /Known result/);
	assert.match(tool("denied"), /rejected/);
	assert.deepEqual(JSON.parse(tool("choose")).answers, [{ id: "color", selected: ["Indigo"] }]);
	assert.match(tool("missing"), /not found/);
	assert.match(JSON.stringify(requests[8].messages), /Additional input/);
	assert.match(JSON.stringify(requests[10].messages), /Continue after stop/);
	const child = requests.find((request) => request.sessionId !== "loop" && !request.purpose);
	const notice = requests[14].messages.find((message) => message.source?.kind === "subagent-settled");
	assert.equal(notice.source.senderSessionId, child.sessionId);
	assert.equal(notice.content.at(-1).text, "Child result");
	if (!compact) {
		assert.equal(requests[15].purpose, undefined);
		assert.match(JSON.stringify(requests[15].messages), /Known result/);
		assert.ok(requests[15].messages.some((m) => m.content[0]?.text === "/compact"));
		return;
	}
	assert.equal(requests[15].purpose, "compaction");
	assert.match(JSON.stringify(requests[15].messages), /Known result/);
	const after = JSON.stringify(requests.at(-1).messages);
	assert.match(after, /Summary marker/);
	assert.match(after, /After compaction/);
	assert.doesNotMatch(after, /Known result/);
}

export function compare(actual, expected, path = "native") {
	if (isDeepStrictEqual(actual, expected)) return;
	if (actual && expected && typeof actual === "object" && typeof expected === "object") {
		assert.equal(Array.isArray(actual), Array.isArray(expected), path);
		assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path);
		for (const key of Object.keys(expected)) compare(actual[key], expected[key], `${path}.${key}`);
	} else assert.equal(actual, expected, path);
}
