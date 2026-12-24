/** Metadata for a stored raster, without inline data or external URLs. */
export type ImageRef = Readonly<{
	attachmentId: string;
	mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
	width: number;
	height: number;
	bytes: number;
	name?: string;
}>;

/** Coordinates shared by all rows derived from one Chat node. */
export type Position = Readonly<{ key: string; turn: number; step: number }>;

/** One display row. Zero coordinates denote an unresolved turn or step. */
export type Row = Position &
	Readonly<{
		kind: "user" | "assistant" | "thinking" | "tool" | "error" | "notice" | "other";
		title: string;
		text: string;
		images?: readonly ImageRef[];
		running: boolean;
	}>;
