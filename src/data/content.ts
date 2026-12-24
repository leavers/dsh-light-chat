import type { ImageRef, Row } from "./row.ts";

/** Minimal content fields shared by user, tool and assistant blocks. */
export type Block = { type?: string; kind?: string; text?: string; attachment?: unknown; toolName?: string };

/** Rebuild the permitted image fields so that extension data stays private. */
function imageRef(value: unknown): ImageRef | undefined {
	if (!value || typeof value !== "object") return;
	const { attachmentId, mediaType, width, height, bytes, name } = value as ImageRef;
	if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mediaType)) return;
	if (
		typeof attachmentId !== "string" ||
		!attachmentId ||
		![width, height, bytes].every((n) => Number.isSafeInteger(n) && n > 0)
	)
		return;
	return { attachmentId, mediaType, width, height, bytes, ...(typeof name === "string" ? { name } : {}) };
}

/** Show file metadata without storage handles. */
function fileLabel(value: unknown): string {
	if (!value || typeof value !== "object") return "[file]";
	const { name, bytes } = value as { name: string; bytes: number };
	return typeof name === "string" && Number.isSafeInteger(bytes) ? `[${name} · ${bytes} B]` : "[file]";
}

/** Keep image placeholders in source order even without an image loader. */
function imageLabel(value: unknown, images: ImageRef[]): string {
	const ref = imageRef(value);
	if (!ref) return "[image]";
	images.push(ref);
	return `[${ref.name ?? ref.mediaType} · ${ref.width}×${ref.height} · ${ref.bytes} B]`;
}

/** Extract displayable content only, dropping opaque extension fields and raw media. */
export function contentOf(blocks: readonly Block[], assistant = false): Pick<Row, "text" | "images"> {
	const images: ImageRef[] = [];
	const parts: string[] = [];
	for (const block of blocks) {
		const type = assistant ? block.kind : block.type;
		if (type === "text" || (assistant && type === "reasoning")) parts.push(block.text ?? "");
		if (type === "image") parts.push(imageLabel(block.attachment, images));
		if (type === "file") parts.push(fileLabel(block.attachment));
		if (type === "tool-addition" || type === "tool-removal") {
			parts.push(parts.length ? "\n" : "", type === "tool-addition" ? "+ " : "- ", block.toolName ?? "");
		}
	}
	return { text: parts.join(""), ...(images.length ? { images } : {}) };
}
