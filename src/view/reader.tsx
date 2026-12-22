/** Controls and values for the current view. */
type ToolbarProps = {
	zh: boolean;
	query: string;
	search: (q: string) => void;
	pos: number;
	select: (i: number) => void;
	hits: { length: number };
	session?: History;
	bottom: boolean;
	latest: () => void;
	unread: number;
	stats: string;
	protectedMode: boolean;
	pinned: number;
	counter: { current: number };
};

import { type Chat, type ImageRef, project } from "../data/project.ts";
import type { createOptions } from "../options/index.ts";
import type { Source } from "../options/stream.ts";
import { createList } from "../window/list.tsx";
import type { Jump } from "../window/position.ts";
import { createEntry } from "./entry.tsx";
import { createFind } from "./find.tsx";
import { createHistory, type History } from "./history.tsx";
import { indexRows, matches } from "./index.ts";
/** Session-scoped read operations. No prompt, queue or approval capability. */
export type ReaderHost = {
	sessions: { binding(id: string): { session: History } | undefined };
	uiConversation: {
		binding(id: string): { target(key: "chat"): Source<Chat | undefined> };
		imageUrl(id: string, image: ImageRef): Promise<string>;
	};
};
/** A fresh reader is mounted for each new session. */
type Props = { sessionId: string; zh: boolean; back: () => void };
/** Keep settings, paging and search controls outside the scrolling window. */
function createToolbar(React: typeof import("react"), options: ReturnType<typeof createOptions>) {
	const Earlier = createHistory(React);
	const Find = createFind(React);
	const { Panel, useOptions } = options;
	return function Toolbar({
		zh,
		query,
		search,
		pos,
		select,
		hits,
		session,
		bottom,
		latest,
		unread,
		stats,
		protectedMode,
		pinned,
		counter,
	}: ToolbarProps) {
		const [settings, change] = useOptions();
		const [panel, setPanel] = React.useState(false);
		const trigger = React.useRef<HTMLButtonElement>(null);
		const close = React.useCallback(() => {
			setPanel(false);
			trigger.current?.focus();
		}, []);
		return (
			<div
				className="vc-bar"
				data-virtual-pinned={pinned}
				ref={(node) => {
					if (node) node.dataset.virtualSubs = String(counter.current);
				}}
			>
				<Find zh={zh} query={query} search={search} pos={pos} select={select} hits={hits} />
				{session && <Earlier session={session} zh={zh} />}
				{!bottom && (
					<button
						type="button"
						className="vc-btn"
						onClick={() => {
							search("");
							latest();
						}}
					>
						{zh ? "回到最新" : "Latest"}
						{unread > 0 ? ` +${unread}` : ""} ↓
					</button>
				)}
				<button
					className="vc-btn vc-push"
					type="button"
					data-virtual-settings=""
					ref={trigger}
					aria-expanded={panel}
					onClick={() => setPanel(!panel)}
				>
					{zh ? "显示设置" : "Display"}
				</button>
				{stats && <span>{stats}</span>}
				{protectedMode && <span>{zh ? "减少预载中" : "Reduced preload"}</span>}
				{panel && <Panel settings={settings} change={change} zh={zh} close={close} />}
			</div>
		);
	};
}
/** Share the controls between sessions but never their search or scroll state. */
export function createReader(
	React: typeof import("react"),
	ctx: ReaderHost,
	options: ReturnType<typeof createOptions>,
) {
	const List = createList(React);
	const Entry = createEntry(React);
	const Toolbar = createToolbar(React, options);
	const { useOptions, useStream } = options;
	return function Reader({ sessionId, zh, back }: Props) {
		const [settings] = useOptions();
		const counter = React.useRef(0);
		const source = ctx.uiConversation.binding(sessionId).target("chat");
		const tracked = React.useMemo(() => counted(source, counter), [source]);
		const { snapshot, protectedMode, stats } = useStream(tracked, settings);
		const index = React.useMemo(() => indexRows(project(snapshot)), [snapshot]);
		const [bottom, setBottom] = React.useState(true);
		const [jump, go] = React.useState<Jump>(null);
		const [query, search] = React.useState("");
		const [pos, select] = React.useState(0);
		const hits = React.useMemo(() => matches(index, query), [index, query]);
		const hit = hits.at(pos % hits.length);
		const image = React.useCallback(
			(ref: ImageRef) => ctx.uiConversation.imageUrl(sessionId, ref),
			[sessionId],
		);
		const session = ctx.sessions.binding(sessionId)?.session;
		const [count, read] = React.useState(0);
		React.useEffect(() => {
			if (bottom) read(index.map.size);
		}, [bottom, index.map.size]);
		React.useEffect(() => {
			if (hit) go((last) => ({ key: hit.key, seq: (last?.seq ?? 0) + 1 }));
		}, [hit?.key, hit?.offset, hit?.length]);
		return (
			<>
				<Toolbar
					{...{ zh, query, search, pos, select, hits, session, bottom, stats, protectedMode, counter }}
					unread={index.map.size - count}
					pinned={index.pinned.size}
					latest={() => go((last) => ({ key: "$end", seq: (last?.seq ?? 0) + 1 }))}
				/>
				{index.ambiguous && (
					<output>
						{zh
							? "标识冲突，定位暂停。可返回原版查看。"
							: "Conflicting IDs. Search paused. Return to Chat for details."}
					</output>
				)}
				{!snapshot && <output>{zh ? "正在载入会话…" : "Loading session…"}</output>}
				<List
					groups={index.groups}
					pinned={index.pinned}
					jump={jump}
					onFollow={setBottom}
					follow={settings.follow}
					overscan={protectedMode ? 0 : settings.overscan}
					inner={protectedMode ? 0 : settings.inner}
					renderRow={(key) => {
						const row = index.map.get(key);
						return (
							row && (
								<Entry
									row={row}
									older={row.turn > 0 && row.turn !== index.lastTurn}
									zh={zh}
									back={back}
									image={image}
									settings={settings}
									hit={hit?.key === key ? hit : undefined}
								/>
							)
						);
					}}
				/>
			</>
		);
	};
}

/** Count active projection subscriptions across preference changes and view disposal. */
function counted<T>(source: Source<T>, counter: { current: number }) {
	return {
		getSnapshot: () => source.getSnapshot(),
		subscribe(callback: () => void) {
			const stop = source.subscribe(callback);
			counter.current++;
			return () => {
				counter.current--;
				stop();
			};
		},
	};
}
