import type { Chat } from "../data/project.ts";
/** DSH enforces engines.dsh at activation. Also reject incompatible client capabilities. */
export function available(version: string, capabilities: boolean) {
	return version === "0.3.0-rc.4" && capabilities;
}
/** Only an open, quiescent session can leave the reader automatically. */
export type Activity = {
	running: boolean;
	openState: string;
	pendingSubmissions: readonly unknown[];
	awaitingFirstTurn: boolean;
};
/** Missing state always requires a manual tab change. */
export function canReturn(optIn: boolean, state?: Activity) {
	return (
		optIn &&
		state?.openState === "open" &&
		state.running === false &&
		state.awaitingFirstTurn === false &&
		empty(state.pendingSubmissions)
	);
}

/** Reject a missing collection or a value that happens to have a length. */
function empty(value: unknown) {
	return Array.isArray(value) && value.length === 0;
}

/** The read-only part of the official Session input machine behind useInput. */
type Input = {
	draft: string;
	phase: string;
	claim?: unknown;
	attachmentIds: readonly unknown[];
	queue: readonly unknown[];
	occurrences: readonly unknown[];
};
/** Read the same input store as useInput at failure time, including changes since render. */
export type Protection = {
	sessions: { binding(id: string): { ctx: unknown; session: { getSnapshot(): Activity } } | undefined };
	conversation: { input: { for(ctx: unknown): { state: { getSnapshot(): Input } } } };
	uiSession: { pendingInteractions: { getSnapshot(): ReadonlyMap<string, unknown> } };
	uiConversation: {
		binding(id: string): {
			openTurn: { getSnapshot(): number | undefined };
			target(name: "chat"): {
				getSnapshot():
					| (Chat & { legacy: { runningCalls: readonly unknown[]; partial: unknown } })
					| undefined;
			};
		};
	};
};

/** Never infer a clean editor from focus, which may have moved before the crash. */
function clearInput(input: Input) {
	return (
		input.phase === "plain" &&
		input.draft === "" &&
		input.claim === undefined &&
		empty(input.queue) &&
		empty(input.attachmentIds) &&
		empty(input.occurrences)
	);
}

/** A disposed binding or incomplete Chat publication cannot establish that switching is safe. */
export function safeToLeave(ctx: Protection, id: string, root: HTMLElement | null) {
	try {
		const panel = root?.closest("[data-phase=active]");
		if (
			!panel ||
			document.querySelector("[role=dialog],dialog[open]") ||
			panel.querySelector("textarea:focus,input:focus,[contenteditable=true]:focus")
		)
			return false;
		const binding = ctx.sessions.binding(id);
		if (!binding || !canReturn(true, binding.session.getSnapshot())) return false;
		if (
			ctx.uiSession.pendingInteractions.getSnapshot().has(id) !== false ||
			!clearInput(ctx.conversation.input.for(binding.ctx).state.getSnapshot())
		)
			return false;
		const conversation = ctx.uiConversation.binding(id);
		const chat = conversation.target("chat").getSnapshot();
		return (
			conversation.openTurn.getSnapshot() === undefined &&
			Array.isArray(chat?.order) &&
			typeof chat?.nodes?.get === "function" &&
			chat.legacy.partial === null &&
			empty(chat.legacy.runningCalls)
		);
	} catch {
		return false;
	}
}
