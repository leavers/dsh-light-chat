import type { ComponentType } from "react";
import { follow, type Registry } from "../compat.ts";
import { createHistoryController } from "../history/controller.ts";
import { notifySlots } from "./notify.ts";

const view = "conversation.view";
const chatModule = "@deepseek-ai/dsh-client-ui-chat";
/** One view entry as exposed by the pinned DSH slot registry. */
type Entry = {
	module?: string;
	options?: { id?: string };
	component?: ComponentType<Record<string, unknown>>;
};
/** Preferences needed to decide whether the native Chat view uses history windows. */
type Options = { useOptions(): readonly [{ historyWindow: boolean }, unknown] };
/** Host capabilities used by this small view-layer enhancement. */
type Host = Registry & {
	sessions: { binding(id: string): { session: unknown } | undefined };
	slots: {
		inject(name: string, fn: () => () => void): void;
		entriesOfSlot(key: string): readonly Entry[];
		subscribe(key: string, notify: () => void): () => void;
		register(options: { name: string; key: string; priority: number }, view: () => null): () => void;
	};
};

/** Verify the exact Session methods expected by the history controller. */
function compatible(session: unknown): session is Parameters<typeof createHistoryController>[0] {
	if (!session || typeof session !== "object") return false;
	const value = session as Record<string, unknown>;
	return (
		typeof value.installWindow === "function" &&
		typeof value.loadOlder === "function" &&
		typeof value.loadThrough === "function" &&
		typeof value.resync === "function" &&
		typeof value.remote === "object" &&
		typeof value.projections === "object"
	);
}

/** Keep the official Chat view intact and layer windowing around its own Session instance. */
export function installNativeHistory(ctx: Host, React: typeof import("react"), options: Options) {
	/** Props passed through the official Chat view unchanged. */
	type Props = Record<string, unknown> & { sessionId?: string };
	/** The controller must follow a Session instance replaced by the manager. */
	type ManagedSession = Parameters<typeof createHistoryController>[0];
	/** Entry known to have a renderer that can be wrapped. */
	type ActiveEntry = Entry & { component: ComponentType<Record<string, unknown>> };
	/** Wrapper state preserved so disposal restores the exact original renderer. */
	type Installed = {
		entry: ActiveEntry;
		original: ComponentType<Record<string, unknown>>;
		wrapper: ComponentType<Record<string, unknown>>;
	};
	return ctx.slots.inject(view, () =>
		follow(ctx, () => {
			let current: Installed | undefined;
			/** Put the official renderer back only if our wrapper still occupies it. */
			function restore() {
				const active = current;
				if (active && active.entry.component === active.wrapper) {
					active.entry.component = active.original;
					notifySlots(ctx.slots, view, "chat", -400);
				}
				current = undefined;
			}
			/** Attach the history host around the winning official Chat view. */
			function wrap() {
				const entries = ctx.slots.entriesOfSlot(view) as readonly Entry[];
				const entry = entries.find((item) => item.module === chatModule && item.options?.id === "chat");
				const original = entry?.component;
				if (!entry || !original) return;
				const target = entry as ActiveEntry;
				const Original = original;
				if (current?.entry === target && target.component === current.wrapper) return;
				restore();
				/** Own the Session history controller for this mounted Chat session. */
				function Host(props: Props) {
					const [settings] = options.useOptions();
					const sessionId = props.sessionId;
					const owned = React.useRef<{ session: ManagedSession; dispose: () => void } | undefined>(undefined);
					// Reconcile after every render: Manager.drop()+get() can replace the
					// Session without changing sessionId, while the Chat view rerenders.
					React.useLayoutEffect(() => {
						if (typeof sessionId !== "string") {
							owned.current?.dispose();
							owned.current = undefined;
							return;
						}
						const session = ctx.sessions.binding(sessionId)?.session;
						if (!settings.historyWindow || !compatible(session)) {
							owned.current?.dispose();
							owned.current = undefined;
							return;
						}
						if (owned.current?.session === session) return;
						owned.current?.dispose();
						owned.current = { session, dispose: createHistoryController(session, document) };
					});
					React.useEffect(
						() => () => {
							owned.current?.dispose();
							owned.current = undefined;
						},
						[],
					);
					return React.createElement(Original as ComponentType<Props>, props);
				}
				// The official view carries slot children/store; retain its entry rather than registering a competing view.
				const wrapper = Host as ComponentType<Record<string, unknown>>;
				current = { entry: target, original: Original, wrapper };
				target.component = wrapper;
				notifySlots(ctx.slots, view, "chat", -400);
			}
			const stop = ctx.slots.subscribe(view, () => {
				try {
					wrap();
				} catch {
					/* A transient registration during startup is retried on the next slot notification. */
				}
			});
			try {
				wrap();
			} catch {
				/* Pinned dependencies will register Chat shortly; subscription retries it. */
			}
			return () => {
				stop();
				restore();
			};
		}),
	);
}
