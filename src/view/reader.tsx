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
	preserve: (keys?: string | readonly string[]) => void;
	counter: ReturnType<typeof subscriptions>;
};

import { type Chat, type ImageRef, project } from "../data/project.ts";
import type { createOptions } from "../options/index.ts";
import type { Source } from "../options/stream.ts";
import { createList } from "../window/list.tsx";
import type { Jump } from "../window/position.ts";
import { createEntry } from "./entry.tsx";
import { createFind } from "./find.tsx";
import { createHistory, type History } from "./history.tsx";
import { appended, createSearch, type Hits, indexRows } from "./index.ts";
import { capture, returnFocus } from "./origin.ts";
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
		preserve,
		counter,
	}: ToolbarProps) {
		const [settings, change] = useOptions();
		const [panel, setPanel] = React.useState(false);
		const trigger = React.useRef<HTMLButtonElement>(null);
		const draft = React.useRef<ReturnType<typeof capture> | null>(null);
		const close = React.useCallback(() => {
			setPanel(false);
			if (trigger.current && draft.current?.selected) returnFocus(trigger.current, draft, () => {});
			else trigger.current?.focus();
		}, []);
		return (
			<div className="vc-bar" ref={counter.attach}>
				<Find
					zh={zh}
					query={query}
					search={search}
					pos={pos}
					select={select}
					hits={hits}
					preserve={preserve}
				/>
				{session && <Earlier session={session} zh={zh} />}
				{!bottom && (
					<button type="button" className="vc-btn" onClick={latest}>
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
					onFocus={({ currentTarget, relatedTarget }) => {
						if (panel) return;
						draft.current =
							relatedTarget instanceof HTMLElement &&
							relatedTarget.isContentEditable &&
							currentTarget.closest("[data-phase=active]")?.contains(relatedTarget)
								? capture(currentTarget, relatedTarget)
								: null;
					}}
					onClick={() => (panel ? close() : setPanel(true))}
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
		const counter = React.useMemo(subscriptions, []);
		const source = ctx.uiConversation.binding(sessionId).target("chat");
		const tracked = React.useMemo(() => counter.track(source), [source, counter]);
		const { snapshot, protectedMode, stats } = useStream(tracked, settings);
		const index = React.useMemo(() => indexRows(project(snapshot)), [snapshot]);
		const [bottom, setBottom] = React.useState(true);
		const { controls, pinned, hit, jump } = useNavigation(React, index, bottom);
		const image = React.useCallback(
			(ref: ImageRef) => ctx.uiConversation.imageUrl(sessionId, ref),
			[sessionId],
		);
		const sourceSession = ctx.sessions.binding(sessionId)?.session;
		const session = React.useMemo(
			() =>
				sourceSession && {
					...counter.track(sourceSession),
					loadOlder: () => sourceSession.loadOlder(),
					consumeOlder: () => sourceSession.consumeOlder(),
				},
			[counter, sourceSession],
		);
		return (
			<>
				<Toolbar {...{ zh, session, stats, protectedMode, counter, bottom }} {...controls} />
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
					pinned={pinned}
					jump={jump}
					onFollow={setBottom}
					follow={settings.follow}
					overscan={protectedMode ? 0 : settings.overscan}
					inner={protectedMode ? 0 : settings.inner}
					renderRow={(key, retained, deferredHeight) => {
						const row = index.map.get(key);
						return (
							row && (
								<Entry
									row={row}
									retained={retained}
									deferredHeight={deferredHeight}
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

/** Keep the live Chat and history listener count current without scheduling a render. */
function subscriptions() {
	let count = 0;
	let host: HTMLElement | null = null;
	/** Update the live diagnostic when either subscription is acquired or released. */
	function report() {
		if (host) host.dataset.virtualSubs = String(count);
	}
	return {
		attach(node: HTMLElement | null) {
			host = node;
			report();
		},
		track<T>(source: Source<T>) {
			return {
				getSnapshot: () => source.getSnapshot(),
				subscribe(callback: () => void) {
					const stop = source.subscribe(callback);
					count++;
					report();
					return () => {
						stop();
						count--;
						report();
					};
				},
			};
		},
	};
}

/** The reader owns only the projection of the current session. */
type RowIndex = ReturnType<typeof indexRows>;
const emptyHits: Hits = { length: 0, at: () => undefined };

/** Discard stale scans, but keep the current highlight in place while indexing new arrivals. */
function useResults(React: typeof import("react"), index: RowIndex, query: string, pos: number) {
	const lookup = React.useMemo(() => (query ? createSearch(query) : null), [query]);
	const [result, save] = React.useState<{ lookup: typeof lookup; index: RowIndex; hits: Hits }>();
	React.useEffect(() => {
		if (!lookup || index.ambiguous) {
			save(undefined);
			return;
		}
		const controller = new AbortController();
		void lookup.scan(index, controller.signal).then((hits) => {
			if (!controller.signal.aborted && hits) save({ lookup, index, hits });
		});
		return () => controller.abort();
	}, [lookup, index]);
	const hits = !index.ambiguous && result?.lookup === lookup ? result.hits : emptyHits;
	const hit = hits.at(pos % hits.length);
	return { hits, hit: hit && result?.index.map.get(hit.key) === index.map.get(hit.key) ? hit : undefined };
}

/** Anchor unread counts to a stable row and derive each search jump from the current projection. */
function useNavigation(React: typeof import("react"), index: ReturnType<typeof indexRows>, bottom: boolean) {
	const [end, go] = React.useState<Jump>(null);
	const [origin, preserve] = React.useState<string | readonly string[]>();
	const pinned = new Set(index.pinned);
	for (const key of typeof origin === "string" ? [origin] : (origin ?? []))
		if (index.map.has(key)) pinned.add(key);
	const [query, setQuery] = React.useState("");
	/** Clearing search also cancels a pending jump to the latest row. */
	function search(q: string) {
		setQuery(q);
		go(null);
	}
	const [{ pos, sequence }, navigate] = React.useState({ pos: 0, sequence: 0 });
	/** Enter navigates again even when there is only one hit. */
	function select(pos: number) {
		navigate((previous) => ({ pos, sequence: previous.sequence + 1 }));
	}
	const { hits, hit } = useResults(React, index, query, pos);
	const tail = React.useRef<string>(undefined);
	const [unread, setUnread] = React.useState(0);
	React.useLayoutEffect(() => {
		if (bottom || !tail.current || !index.map.has(tail.current)) tail.current = index.tail;
		setUnread(appended(index, tail.current));
	}, [bottom, index]);
	const jump = hit ? { key: hit.key, seq: sequence } : end;
	const controls = {
		query,
		hits,
		pos,
		search,
		select,
		preserve,
		unread,
		latest: () => {
			setQuery("");
			go((last) => ({ key: "$end", seq: (last?.seq ?? 0) + 1 }));
		},
	};
	return { controls, pinned, hit, jump };
}
