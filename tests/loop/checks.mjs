import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

function sectionText(kind, { name, text }, home, origin) {
	if (kind === "time-context" && name === "time-context")
		return text
			.replace(/^(Time sampled while preparing turn \d+, step \d+: )[0-9T:+-]+/, "$1TIME")
			.replace(/^(Elapsed since the preceding model-visible message: )[\ddhms ]+\.$/m, "$1TIME.");
	if (kind !== "runtime-context") return text;
	if (["working-directory:current", "sandbox:policy"].includes(name))
		return text.replace(`"${home}/main"`, '"$HOME/main"');
	if (name === "app:web-surface") return text.replace(`"${origin}"`, '"$ORIGIN"');
	return text;
}

function reminder({ role, source, content }, home, origin) {
	if (role !== "user" || source?.form !== "snapshot" || content[0]?.type !== "text") return;
	if (!["runtime-context", "time-context"].includes(source.kind)) return;
	const block = content[0];
	if (!block.text.startsWith("<system-reminder>\n")) return;
	for (const section of source.sections) {
		const value = sectionText(source.kind, section, home, origin);
		if (value !== section.text) {
			block.text = block.text.replace(section.text, () => value);
			section.text = value;
		}
	}
}

// Only the generated first line is dynamic. File contents can quote that very same line.
function resultPath(callId, content, home, meta) {
	const name = { "read-one": "seed.txt", accepted: "accepted.txt", missing: "missing.txt" }[callId];
	if (!name) return;
	const path = `${home}/main/${name}`;
	const header = callId === "missing" ? `Error: cannot read "${path}": not found` : `<path>${path}</path>`;
	const first = content?.[0];
	if (first?.type === "text" && first.text.split("\n", 1)[0] === header)
		first.text = first.text.replace(home, "$HOME");
	if (meta?.path === path) meta.path = `$HOME/main/${name}`;
}

function withStableIds(trace) {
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
			return value;
		}),
	);
}

export function canonicalize(trace, home, origin) {
	const result = withStableIds(trace);
	for (const message of result.requests.flatMap((request) => request.messages)) {
		reminder(message, home, origin);
		if (
			message.role === "tool" &&
			message.source?.kind === "tool" &&
			message.source.callId === message.toolCallId
		)
			resultPath(message.toolCallId, message.content, home);
	}
	for (const { type, data } of result.events ?? []) {
		if (type === "tool/result") resultPath(data.message.toolCallId, data.message.content, home, data.meta);
	}
	for (const row of result.chat?.flatMap((checkpoint) => checkpoint.rows) ?? []) {
		if (row.kind === "context") reminder({ role: "user", ...row }, home, origin);
		if (row.kind === "tool-call") resultPath(row.callId, row.content, home);
	}
	return result;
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

function verifyChat(chat, events, compact) {
	assert.equal(chat.length, 12);
	assert.deepEqual(chat[6], chat[7], "Reload changed the interrupted stream before Stop");
	const rows = chat.at(-1).rows;
	const calls = rows.filter((node) => node.kind === "tool-call");
	const results = events.filter((event) => event.type === "tool/result");
	assert.equal(calls.length, results.length);
	for (const [i, { data }] of results.entries()) {
		const { callId, turn, step, content } = calls[i];
		assert.deepEqual(
			[callId, turn, step, content],
			[data.message.toolCallId, data.turn, data.step, data.message.content],
		);
	}
	assert.equal(
		rows.some((node) => node.compacted),
		compact,
	);
	assert.ok(rows.some((node) => node.kind === "user" && node.content[0].text === "Additional input"));
}

export function verify({ requests, events, files, chat }, compact) {
	verifyEvents(events);
	verifyChat(chat, events, compact);
	assert.deepEqual(files, { "accepted.txt": "accepted", "seed.txt": "Known result" });
	assert.equal(requests.length, compact ? 17 : 16);
	const first = requests[0];
	assert.equal(first.messages[0].role, "system");
	assert.ok(first.tools.some((tool) => tool.name === "read"));
	assert.ok(first.toolHistory);
	const tool = (id) => requests[6].messages.find((m) => m.toolCallId === id).content[0].text;
	assert.match(tool("read-one"), /Known result/);
	assert.match(tool("denied"), /rejected/);
	assert.deepEqual(JSON.parse(tool("choose")).answers, [
		{ id: "color", selected: [], custom: "Midnight blue" },
	]);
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
	} else assert.equal(actual, expected, `${path} ${JSON.stringify({ expected, actual })}`);
}
