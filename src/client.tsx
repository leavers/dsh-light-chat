import type { ComponentType, ReactNode } from "react";
import { createOptions } from "./options/index.ts";
import { available, canReturn } from "./view/guards.ts";
import { createReader, type ReaderHost } from "./view/reader.tsx";
import { style } from "./view/style.ts";

const id = "dsh-virtual-chat";
/** React comes from the active DSH module loader. */
type Api = typeof import("react");
/** Only read faces and slot lifetime management are exposed to the view. */
interface Context extends ReaderHost {
	locale: { register(id: string, messages: unknown): () => void; bind(id: string): (key: string) => string };
	slots: {
		inject(name: string, fn: () => () => void): void;
		register(options: unknown, View: ComponentType<{ sessionId: string }>): () => void;
	};
	effect(fn: () => () => void): void;
}
/** rc.4 pins Chat first. Do not change any sibling conversation or send a command. */
function original(root: HTMLElement | null) {
	const tab = root
		?.closest("[data-phase=active]")
		?.querySelector<HTMLButtonElement>("[data-conversation-tabs] button[role=tab]");
	if (tab && tab.getAttribute("aria-selected") === "false") tab.click();
}
/** Bind a separate reader to the session's existing projection. */
function register(ctx: Context, React: Api) {
	const boot = (window as Window & { __DSH_BOOT__?: { release?: { version?: string } } }).__DSH_BOOT__;
	if (
		!available(
			boot?.release?.version ?? "",
			[ctx.uiConversation?.binding, ctx.sessions?.binding, React.useSyncExternalStore].every(
				(x) => typeof x === "function",
			),
		)
	)
		return;
	ctx.effect(() => ctx.locale.register(id, { en: { label: "Virtual" }, zh: { label: "轻量" } }));
	const t = ctx.locale.bind(id);
	const options = createOptions(React);
	const Reader = createReader(React, ctx, options);
	const name = "conversation.view";
	/** Keep the manual exit mounted even when an unfamiliar projection breaks rendering. */
	class Boundary extends React.Component<
		{ children: ReactNode; zh: boolean; onFailure: () => void },
		{ failed: boolean }
	> {
		state = { failed: false };
		componentDidCatch() {
			this.props.onFailure();
		}
		static getDerivedStateFromError() {
			return { failed: true };
		}
		render() {
			return this.state.failed ? (
				<div role="alert">
					{this.props.zh ? "无法显示此会话，请返回原版。" : "Cannot display this session. Return to Chat."}
				</div>
			) : (
				this.props.children
			);
		}
	}
	ctx.slots.inject(name, () =>
		ctx.slots.register({ name, id, order: 1, locale: id, label: () => t("label") }, ({ sessionId }) => {
			const root = React.useRef<HTMLElement>(null);
			const [settings] = options.useOptions();
			const zh = t("label") === "轻量";
			const back = React.useCallback(() => original(root.current), []);
			return (
				<section data-virtual-chat="" ref={root}>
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
						onFailure={() => {
							if (!settings.autoReturn) return;
							const session = ctx.sessions.binding(sessionId)?.session;
							if (
								canReturn(true, session?.getSnapshot()) &&
								!document.querySelector("[role=dialog],dialog[open]") &&
								!root.current
									?.closest("[data-phase]")
									?.querySelector("textarea:focus,[contenteditable=true]:focus")
							)
								back();
						}}
					>
						<Reader sessionId={sessionId} zh={zh} back={back} />
					</Boundary>
				</section>
			);
		}),
	);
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
			inject: ["slots", "locale", "sessions", "uiConversation"],
			apply(ctx: Context) {
				register(ctx, React);
			},
		};
	},
});
