import { type Block, contentOf } from "./content.ts";
import { readNotice } from "./notices.ts";
import type { Position, Row } from "./row.ts";
import { toolRows } from "./tools.ts";

/** Display types shared with the renderer. */
export type { ImageRef, Row } from "./row.ts";

/** A published node carries its location separately from the opaque payload. */
type ChatNode = {
	readonly key: string;
	readonly anchorSeq?: number;
	readonly kind: string;
	readonly visibility: "visible" | "hidden";
	readonly data: unknown;
	readonly location: {
		readonly kind: string;
		readonly turn?: { turn: number };
		readonly step?: { step: number };
	};
};

/** The Chat snapshot consumed by the reader. The keyed store stays live across publications. */
export type Chat = {
	readonly order: readonly string[];
	readonly nodes: { get(key: string): ChatNode | undefined };
};

const cache = new WeakMap<ChatNode, readonly Row[]>();

/** The live and finalized assistant use the same block list. */
type Assistant = { status: string; blocks: readonly Block[] };

/** Group adjacent answer and reasoning fragments without replaying tool heads. */
function assistantRows(base: Position, data: Assistant): Row[] {
	const groups: { kind: "assistant" | "thinking"; parts: Block[] }[] = [];
	for (const block of data.blocks) {
		if (block.kind !== "image" && !((block.kind === "text" || block.kind === "reasoning") && block.text))
			continue;
		const kind = block.kind === "reasoning" ? "thinking" : "assistant";
		const previous = groups.at(-1);
		if (previous?.kind === kind) previous.parts.push(block);
		else groups.push({ kind, parts: [block] });
	}
	return groups.map(({ kind, parts }, index) => ({
		...base,
		kind,
		key: `${kind}:${index}:${base.key}`,
		title: "",
		...contentOf(parts, true),
		running: data.status === "running",
	}));
}

/** An incomplete card must not displace other messages or expose its raw payload. */
function rowsFor(node: ChatNode): readonly Row[] {
	const base = {
		key: node.anchorSeq === undefined ? node.key : `${node.anchorSeq}:${node.key}`,
		turn: node.location.turn?.turn ?? 0,
		step: node.location.step?.step ?? 0,
		title: "",
		running: false,
	};
	try {
		const rows = displayRows(node, base);
		if (
			rows?.every(
				(row) => typeof row.title === "string" && (node.kind === "tool-call" || typeof row.text === "string"),
			)
		)
			return rows;
	} catch {
		// Reuse the same route back to Chat as for unsupported extensions.
	}
	return [{ ...base, kind: "other", title: node.kind, text: node.kind }];
}

/** Project only registered display fields. Structural nodes have no rows. */
function displayRows(
	node: ChatNode,
	base: Position & { title: string; running: boolean },
): readonly Row[] | undefined {
	if (node.kind === "tool-call") return toolRows(base, node.data);
	if (node.kind === "assistant-step") return assistantRows(base, node.data as Assistant);
	if (["user", "steering", "context", "turn-trigger"].includes(node.kind)) {
		const { content, producer } = node.data as { content: readonly Block[]; producer?: { label: string } };
		const kind = node.kind === "user" || node.kind === "steering" ? "user" : "notice";
		return [{ ...base, kind, title: producer?.label ?? "", ...contentOf(content) }];
	}
	if (["system-prompt", "turn-process", "turn-tail"].includes(node.kind)) return [];
	const notice = readNotice(node.kind, () => node.data);
	return notice && [{ ...base, ...notice }];
}

/** Read visible nodes in Chat order, returning no rows before the first publication. */
export function project(chat: Chat | undefined): readonly Row[] {
	if (!chat) return [];
	const rows: Row[] = [];
	for (const key of chat.order) {
		const node = chat.nodes.get(key);
		if (node?.visibility !== "visible") continue;
		let part = cache.get(node);
		if (!part) {
			part = rowsFor(node);
			cache.set(node, part);
		}
		for (const row of part) rows.push(row);
	}
	return rows;
}
