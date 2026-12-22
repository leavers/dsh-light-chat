import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

// Keep the first shifted row, including on insertion/deletion. Never emit the trace itself.
function first(actual, expected, path) {
	if (isDeepStrictEqual(actual, expected)) return;
	if (!actual || !expected || typeof actual !== "object" || typeof expected !== "object") return path;
	if (Array.isArray(actual) !== Array.isArray(expected)) return path;
	for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
		const next = [...path, key];
		if (!Object.hasOwn(actual, key) || !Object.hasOwn(expected, key)) return next;
		const difference = first(actual[key], expected[key], next);
		if (difference) return difference;
	}
	return path;
}

function sample(value) {
	if (value === undefined) return { missing: true };
	if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
	const { kind, role, turn, step, name, callId, toolCallId, isError } = value.data ?? value;
	const json = JSON.stringify(value);
	return {
		kind,
		type: value.type,
		role,
		turn,
		step,
		name,
		callId,
		toolCallId: toolCallId ?? value.data?.message?.toolCallId,
		isError,
		length: json.length,
		digest: createHash("sha256").update(json).digest("hex").slice(0, 16),
	};
}

function evidence(actual, expected, path) {
	const at = (root, keys) => keys.reduce((value, key) => value?.[key], root);
	const index = path.indexOf("rows");
	const checkpoint = index < 0 ? undefined : at(expected, path.slice(0, index))?.target;
	const position = index < 0 ? path.findLastIndex((key) => /^\d+$/.test(key)) : index + 1;
	const keys = position < 0 ? path : path.slice(0, position + 1);
	return {
		checkpoint,
		row: position < 0 ? undefined : Number(path[position]) + 1,
		expected: sample(at(expected, keys)),
		actual: sample(at(actual, keys)),
	};
}

export function compare(actual, expected, label = "native") {
	const path = first(actual, expected, []);
	if (!path) return;
	assert.fail(`${[label, ...path].join(".")} ${JSON.stringify(evidence(actual, expected, path))}`);
}

// An assertion or malformed native record can fail before there is a candidate to compare.
export function verifySection(label, records, check) {
	try {
		check();
	} catch (error) {
		if (error.message.startsWith("native.")) throw error;
		const location = error.stack?.match(/checks\.mjs:\d+:\d+/)?.[0];
		assert.fail(
			`native.${label} ${JSON.stringify({ location, count: records?.length, sample: sample(records) })}`,
		);
	}
}
