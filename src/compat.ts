import type { ComponentType } from "react";

export const view = "conversation.view";
const composer = "conversation.composer.bar";
/** One winning slot entry, excluding shadowed or failed occupants. */
export type SlotEntry = {
	module?: string;
	options?: { id?: string; key?: string; priority?: number };
	component?: ComponentType<Record<string, unknown>> | null;
};
/** Watch declarations independently of any Session's first Chat publication. */
export type Registry = {
	slots: {
		entriesOfSlot(key: string): readonly SlotEntry[];
		subscribe(key: string, notify: () => void): () => void;
	};
	uiConversation: {
		views: {
			entries(): readonly { target: string; create: unknown }[];
			subscribe(notify: () => void): () => void;
		};
	};
};
/** A binding can expose target('chat') before any Chat builder has been installed. */
function ready({ slots, uiConversation }: Registry) {
	return (
		slots
			.entriesOfSlot(view)
			.some((entry) => entry.options?.id === "chat" && entry.module === "@deepseek-ai/dsh-client-ui-chat") &&
		slots.entriesOfSlot(composer)[0]?.module === "@deepseek-ai/dsh-client-ui-conversation" &&
		uiConversation.views
			.entries()
			.some((entry) => entry.target === "chat" && typeof entry.create === "function")
	);
}
/** Registering our own tab also invalidates the view list synchronously. */
export function follow(ctx: Registry, install: () => () => void) {
	let remove: (() => void) | undefined;
	let updating = false;
	/** Apply a capability change exactly once, even when the slot registry notifies synchronously. */
	function refresh() {
		if (updating) return;
		updating = true;
		try {
			if (ready(ctx)) remove ??= install();
			else {
				remove?.();
				remove = undefined;
			}
		} finally {
			updating = false;
		}
	}
	const stops: (() => void)[] = [];
	/** Roll back partial setup even when the slot owner never receives its disposer. */
	function dispose() {
		updating = true;
		for (const stop of stops) stop();
		remove?.();
	}
	try {
		stops.push(ctx.slots.subscribe(view, refresh));
		stops.push(ctx.slots.subscribe(composer, refresh));
		stops.push(ctx.uiConversation.views.subscribe(refresh));
		refresh();
		return dispose;
	} catch (error) {
		dispose();
		throw error;
	}
}
