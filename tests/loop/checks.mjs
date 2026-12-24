import assert from "node:assert/strict";
import { compare, verifySection } from "./difference.mjs";

export { compare };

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

// Only envelope IDs are ephemeral. Tool call IDs, schemas, inputs and outputs are script data.
function withStableIds(trace) {
	const ids = new Map();
	function stable(id) {
		if (!ids.has(id)) ids.set(id, ids.size);
		return `#${ids.get(id)}`;
	}
	function uuid(object, key) {
		if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(object[key])) object[key] = stable(object[key]);
	}
	function sourceIds(source) {
		if (source?.kind === "user") uuid(source, "rpcId");
		if (source?.kind === "subagent-settled") uuid(source, "senderSessionId");
		if (source?.kind !== "compact-checkpoint") return;
		uuid(source, "compactionId");
		if (source.sourceCommandId)
			source.sourceCommandId = source.sourceCommandId.replace(/^cmd-[a-f0-9]{8}(?=-)/, stable);
	}
	const result = JSON.parse(JSON.stringify(trace));
	for (const request of result.requests) {
		uuid(request, "sessionId");
		for (const update of request.toolHistory?.updates ?? []) uuid(update, "messageId");
	}
	for (const message of result.requests.flatMap((request) => request.messages)) {
		uuid(message, "id");
		if (message.role === "user") sourceIds(message.source);
	}
	for (const { type, data } of result.events ?? []) {
		if (type === "tool/result") uuid(data.message, "id");
	}
	for (const row of result.chat?.flatMap((checkpoint) => checkpoint.rows) ?? []) {
		if (row.kind === "user") uuid(row, "messageId");
		if (["user", "turn-trigger"].includes(row.kind)) sourceIds(row.source);
	}
	return result;
}

function normalizeCheckpoint(message, home) {
	if (message.role !== "user" || message.source?.kind !== "compact-checkpoint") return;
	for (const block of message.content)
		if (block.type === "text") block.text = block.text.replaceAll(home, "$HOME");
}

export function canonicalize(trace, home, origin) {
	const result = withStableIds(trace);
	for (const message of result.requests.flatMap((request) => request.messages)) {
		reminder(message, home, origin);
		normalizeCheckpoint(message, home);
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
	const observed = tools.map(({ type, data }) =>
		type === "tool/call"
			? { type, callId: data.callId, name: data.name }
			: { type, callId: data.message?.toolCallId, isError: data.message?.isError },
	);
	compare(
		observed,
		expected.flatMap(([callId, name, isError]) => [
			{ type: "tool/call", callId, name },
			{ type: "tool/result", callId, isError },
		]),
		"native.events",
	);
	for (let i = 0; i < expected.length; i++) {
		const call = tools[i * 2].data;
		const result = tools[i * 2 + 1].data;
		compare(
			{ turn: result.turn, step: result.step },
			{ turn: call.turn, step: call.step },
			`native.events.${i * 2 + 1}`,
		);
	}
	const reasons = events
		.filter((e) => e.type === "turn/end" && e.data.reason.kind !== "completed")
		.map((e) => e.data.reason);
	assert.deepEqual(reasons, [{ kind: "aborted", reason: { kind: "user" } }]);
}

function verifyChat(chat, events, compact) {
	assert.equal(chat.length, 12);
	compare(chat[7], chat[6], "native.chat.7");
	const rows = chat.at(-1).rows;
	const calls = rows.filter((node) => node.kind === "tool-call");
	const results = events.filter((event) => event.type === "tool/result");
	const target = chat.at(-1).target;
	compare(
		{ target, rows: calls.map(({ callId, turn, step, content }) => ({ callId, turn, step, content })) },
		{
			target,
			rows: results.map(({ data }) => ({
				callId: data.message.toolCallId,
				turn: data.turn,
				step: data.step,
				content: data.message.content,
			})),
		},
		"native.chat.11.tools",
	);
	assert.equal(
		rows.some((node) => node.compacted),
		compact,
	);
	assert.ok(rows.some((node) => node.kind === "user" && node.content[0].text === "Additional input"));
}

export function verify({ requests, events, files, chat, version }, compact) {
	assert.equal(typeof version, "string", "verify requires the DSH version from the trace");
	verifySection("events", events, () => verifyEvents(events));
	verifySection("chat", chat, () => verifyChat(chat, events, compact));
	compare(files, { "accepted.txt": "accepted", "seed.txt": "Known result" }, "native.files");
	verifySection("requests", requests, () => verifyRequests(requests, compact, version));
}

function atLeast(version, major, minor) {
	const [maj, min] = version.split(".").map(Number);
	return maj > major || (maj === major && min >= minor);
}

function verifyRequests(requests, compact, version) {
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
	// DSH 0.4 checkpoints quote recent dialogue and tool results instead of dropping them.
	if (atLeast(version, 0, 4)) assert.match(after, /Known result/);
	else assert.doesNotMatch(after, /Known result/);
}
