import type { Row } from "./row.ts";

/** The node itself supplies the key and placement of a notice. */
type Notice = Pick<Row, "title" | "text" | "kind" | "running">;
/** Public compaction counts when summary evidence is loaded. */
type Summary = { shadowedItemCount: number | null; shadowedTokenCount: number | null };
/** One command, allowing either half of the run and result pair to be absent. */
type Command = {
	name: string | null;
	args: string | null;
	outcome: { kind: "success" | "error"; text?: string } | null;
};
/** Fields displayed for one failed model request. */
type Retry = {
	retry: number;
	provider: string;
	failure: { message: string; code?: string };
	retryState: string;
};
/** Published lifecycle of a retry sequence. */
type RetryChain = { current: Retry; attempts: readonly Retry[]; inFlight: boolean; failed: boolean };

/** Assemble the displayed status for an event. */
function notice(text: string, error = false, running = false): Notice {
	return { title: "", text, kind: error ? "error" : "notice", running };
}

/** Omit unavailable counts rather than treating them as zero. */
function summary(data: Summary): string {
	const items = data.shadowedItemCount == null ? "" : `${data.shadowedItemCount} items`;
	const tokens = data.shadowedTokenCount == null ? "" : `${data.shadowedTokenCount} tokens`;
	return ["Compacted", items, tokens].filter(Boolean).join(" ");
}

/** Preserve the separator already included in command arguments. */
function command(data: Command, compaction?: Summary | null): Notice {
	const request = data.name ? `/${data.name}${data.args ?? ""}` : "";
	const result = data.outcome?.text ?? (compaction && summary(compaction));
	return notice(
		[request, result].filter(Boolean).join("\n"),
		data.outcome?.kind === "error",
		data.outcome === null,
	);
}

/** Keep stable codes when the sanitized message is empty. */
function failure(data: { code?: string; message: string }): string {
	return [data.code, data.message].filter(Boolean).join(" ");
}

/** Include each failure once, including the current attempt. */
function retry(data: RetryChain): Notice {
	const messages = data.attempts.map((a) => `${a.provider} #${a.retry} ${failure(a.failure)}`);
	return notice(messages.join("\n"), data.failed, data.inFlight || data.current.retryState === "scheduled");
}

/** A progress marker may be replaced by a committed summary. */
function compactionNotice(data: unknown): Notice {
	const progress = data as { kind: string; status: string; error?: string };
	if (progress.kind !== "compaction-progress") return notice(summary(data as Summary));
	return notice(
		progress.error ?? `Compaction ${progress.status}`,
		!!progress.error,
		progress.status === "running",
	);
}

/** Read display fields only. Checkpoints and unregistered payloads are opaque. */
export function readNotice(kind: string, read: () => unknown): Notice | undefined {
	switch (kind) {
		case "command":
			return command(read() as Command);
		case "manual-compaction": {
			const manual = read() as { command: Command; compaction: Summary | null };
			return command(manual.command, manual.compaction);
		}
		case "compaction":
			return compactionNotice(read());
		case "model-retry":
			return retry(read() as RetryChain);
		case "turn-error":
			return notice(failure(read() as { code?: string; message: string }), true);
		case "turn-max-tokens":
			return notice("Output token limit reached");
		case "inherited-history":
			return notice("Inherited history");
		case "unknown": {
			const title = (read() as { type: string }).type;
			return { ...notice(title), title, kind: "other" };
		}
		default:
			return undefined;
	}
}
