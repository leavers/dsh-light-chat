import { type Block, contentOf } from "./content.ts";
import type { Position, Row } from "./row.ts";

/** Public fields available across preparing, started and settled calls. */
type Call = {
	callId: string;
	name: string;
	kind?: "tool-result";
	args?: { textPrefix(key: string, limit: number): string | undefined };
	argsRaw?: string;
	call?: { argsRaw: string } | null;
	isError?: boolean;
	error?: { name: string; code: string; reason?: string };
	content?: readonly Block[];
	subCalls: readonly Call[];
};

/** Prefer the host's incremental argument reader, bounding the legacy fallback. */
function description(call: Call, raw: string): string {
	if (call.args?.textPrefix) return call.args.textPrefix("description", 120) ?? "";
	if (!raw || raw.length > 4096) return "";
	try {
		const value = JSON.parse(raw)?.description;
		return typeof value === "string" ? value.slice(0, 120) : "";
	} catch {
		return "";
	}
}

/** Preserve the exact request string and displayable result for copying. */
function body(call: Call, raw: string): Pick<Row, "text" | "images"> {
	const lines = [call.name || call.callId, raw];
	const error = call.error;
	if (error) lines.push([error.name, error.code, error.reason].filter(Boolean).join(" "));
	const { text, images } = contentOf(call.content ?? []);
	lines.push(text);
	return { text: lines.filter(Boolean).join("\n"), images };
}

/** Materialize a tool body at most once when its text or images are requested. */
function asRow(base: Position, call: Call): Row {
	const raw = call.call?.argsRaw ?? call.argsRaw ?? "";
	const title = [call.name || call.callId, description(call, raw)].filter(Boolean).join(" · ");
	let value: ReturnType<typeof body> | undefined;
	const read = () => {
		if (value) return value;
		try {
			value = body(call, raw);
		} catch {
			// Lazy results are read after projection, including during asynchronous search.
			value = { text: title };
		}
		return value;
	};
	return {
		...base,
		title,
		kind: call.isError ? "error" : "tool",
		running: call.kind !== "tool-result",
		get text() {
			return read().text;
		},
		get images() {
			return read().images;
		},
	};
}

const children = new WeakMap<Call, Row>();

/** Reuse immutable dispatch results when a sibling or parent changes. */
function childRow(base: Position, child: Call): Row {
	const key = `sub:${base.key.length}:${base.key}${child.callId}`;
	const previous = children.get(child);
	if (previous?.key === key && previous.turn === base.turn && previous.step === base.step) return previous;
	const row = asRow({ ...base, key }, child);
	children.set(child, row);
	return row;
}

/** Flatten a tool tree in dispatch order while deferring potentially large results. */
export function toolRows(base: Position, data: unknown): readonly Row[] {
	const { root } = data as { root: Call };
	const rows: Row[] = [asRow(base, root)];
	/** Scope child IDs by their root to keep keys stable across dispatch updates. */
	function append(call: Call) {
		for (const child of call.subCalls) {
			rows.push(childRow(base, child));
			append(child);
		}
	}
	append(root);
	return rows;
}
