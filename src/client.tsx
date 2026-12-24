import type { ComponentType, ReactNode } from "react";
import { follow, type Registry, view } from "./compat.ts";
import { installNativeHistory } from "./native/history.ts";
import { installNativeLeaves } from "./native/leaf.tsx";
import { createOptions } from "./options/index.ts";
import { available, type Protection, safeToLeave } from "./view/guards.ts";
import { createReader, type ReaderHost } from "./view/reader.tsx";
import { style } from "./view/style.ts";

const id = "dsh-light-chat";
/** React comes from the active DSH module loader. */
type Api = typeof import("react");
/** Only read faces and slot lifetime management are exposed to the view. */
type Context = ReaderHost &
	Registry &
	Protection & {
		locale: {
			register(id: string, messages: unknown): () => void;
			bind(id: string): (key: string) => string;
		};
		slots: {
			inject(name: string, fn: () => () => void): void;
			register<P>(options: unknown, View: ComponentType<P>): () => void;
			entriesOfSlot(key: string): readonly {
				module?: string;
				options?: { id?: string; key?: string; priority?: number };
				component?: ComponentType<Record<string, unknown>>;
			}[];
			subscribe(key: string, notify: () => void): () => void;
		};
		effect(fn: () => () => void): void;
	};
/** rc.4 pins Chat first. Do not change any sibling conversation or send a command. */
function original(root: HTMLElement | null) {
	const tab = root
		?.closest("[data-phase=active]")
		?.querySelector<HTMLButtonElement>("[data-conversation-tabs] button[role=tab]");
	if (tab && tab.getAttribute("aria-selected") === "false") tab.click();
}
/** Keep failure handling outside the reader's subscriptions. */
function createBoundary(React: Api) {
	/** Keep the manual exit mounted even when an unfamiliar projection breaks rendering. */
	return class Boundary extends React.Component<
		{ children: ReactNode; zh: boolean; onFailure?: () => void },
		{ failed: boolean }
	> {
		state = { failed: false };
		private disposed = false;
		componentWillUnmount() {
			this.disposed = true;
		}
		componentDidCatch() {
			// The parent ref is attached after a first-render failure.
			queueMicrotask(() => {
				if (!this.disposed) this.props.onFailure?.();
			});
		}
		static getDerivedStateFromError() {
			return { failed: true };
		}
		render() {
			return this.state.failed ? (
				<div role="alert">
					{this.props.zh ? "无法显示此会话。" : "Cannot display this session. "}
					{this.props.onFailure
						? this.props.zh
							? "为保护草稿和未完成的操作，已暂停自动返回。请手动返回原版。"
							: "Automatic return paused to protect drafts and unfinished actions. Return to Chat manually."
						: this.props.zh
							? "请手动返回原版。"
							: "Return to Chat manually."}
				</div>
			) : (
				this.props.children
			);
		}
	};
}
/** Bind a separate reader to the session's existing projection. */
function register(ctx: Context, React: Api) {
	const boot = (window as Window & { __DSH_BOOT__?: { release?: { version?: string } } }).__DSH_BOOT__;
	if (
		!available(
			boot?.release?.version ?? "",
			[
				ctx.uiConversation?.binding,
				ctx.sessions?.binding,
				React.useSyncExternalStore,
				ctx.slots?.inject,
				ctx.slots?.register,
				ctx.slots?.subscribe,
				ctx.slots?.entriesOfSlot,
				ctx.uiConversation?.views?.entries,
				ctx.uiConversation?.views?.subscribe,
			].every((x) => typeof x === "function"),
		)
	)
		return;
	ctx.effect(() => ctx.locale.register(id, { en: { label: "Light Chat" }, zh: { label: "轻量" } }));
	const t = ctx.locale.bind(id);
	const options = createOptions(React);
	const Reader = createReader(React, ctx, options);
	const Boundary = createBoundary(React);
	ctx.slots.inject(view, () =>
		follow(ctx, () =>
			ctx.slots.register<{ sessionId: string }>(
				{ name: view, id, order: 1, locale: id, label: () => t("label") },
				({ sessionId }) => {
					const root = React.useRef<HTMLElement>(null);
					const [settings] = options.useOptions();
					const zh = t("label") === "轻量";
					const back = React.useCallback(() => original(root.current), []);
					return (
						<section data-light-chat="" ref={root}>
							<style>{style}</style>
							<div className="vc-bar">
								<button className="vc-btn" data-virtual-back="" type="button" onClick={back}>
									← {zh ? "返回原版" : "Back to Chat"}
								</button>
								<span className="vc-push vc-faint">
									{zh ? "仅搜索已加载内容" : "Search covers loaded content only"}
								</span>
							</div>
							<Boundary
								key={sessionId}
								zh={zh}
								onFailure={
									settings.autoReturn
										? () => {
												if (safeToLeave(ctx, sessionId, root.current)) back();
											}
										: undefined
								}
							>
								<Reader sessionId={sessionId} zh={zh} back={back} />
							</Boundary>
						</section>
					);
				},
			),
		),
	);
	installNativeHistory(ctx, React, options);
	ctx.effect(() => installNativeLeaves(ctx, React, options));
}
/** The host supplies React to all registered client modules. */
interface Loader {
	load(entry: { id: string; factory: (require: (name: "react") => Api) => unknown }): void;
}
(window as Window & typeof globalThis & { __ModuleLoader__: Loader }).__ModuleLoader__.load({
	id,
	factory(require) {
		const React = require("react");

		return {
			inject: ["slots", "locale", "sessions", "uiConversation", "uiSession", "conversation"],
			apply(ctx: Context) {
				register(ctx, React);
			},
		};
	},
});
