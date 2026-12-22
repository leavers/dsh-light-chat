import type { ReactNode, Ref } from "react";
import { type Layout, layout, type Preload, type Turn, visibleRows } from "./layout.ts";
import { type Metrics, measure } from "./measure.ts";
import { observe, retained, sample } from "./observe.ts";
import { type Jump, locate, type Position } from "./position.ts";

/** Mount one list per session. Pass a new groups array when the order or membership changes. */
export type Props = Preload & {
	groups: readonly Turn[];
	renderRow: (key: string, retained: boolean, deferredHeight?: number) => ReactNode;
	jump: Jump;
	follow: boolean;
	onFollow: (atBottom: boolean) => void;
};

/** Layout and cursor from the same snapshot, plus newly observed dimensions. */
type State = {
	groups: readonly Turn[];
	metrics: Metrics;
	heights: Metrics["rows"];
	index: Layout;
	position: Position;
	keep: Set<string>;
};

/** Use a provisional viewport until the first layout read. */
function initial(props: Props): State {
	const metrics: Metrics = { height: 600, width: 0, rows: new Map() };
	const index = layout(props.groups, metrics.rows);
	const position = locate(index, { ...props, height: metrics.height });
	return { groups: props.groups, metrics, heights: metrics.rows, index, position, keep: new Set() };
}

/** Reuse the index while scrolling and update the anchor before rendering changed groups. */
function project(props: Props, state: State) {
	const { groups } = props;
	const { rows: heights, height } = state.metrics;
	const outdated = state.groups !== groups || heights !== state.heights;
	const index = outdated ? layout(groups, heights) : state.index;
	const position = locate(index, { ...props, height, mark: state.metrics.mark }, state.position);
	return { groups, heights, index, position };
}

/** Record an explicit scroll and the interaction state before virtual rows change. */
function movement(root: HTMLElement, state: State) {
	const { position, metrics, index } = state;
	const screen = { height: metrics.height, follow: false, jump: position.jump };
	return {
		keep: retained(root),
		position: locate(index, screen, position, root.scrollTop),
	};
}

/** Capture a scroll delivered between renders, unless the caller issued a new jump. */
function pending(root: HTMLElement | null, state: State, last: number, jump: Jump) {
	if (!root || !root.clientHeight || Math.abs(root.scrollTop - last) <= 1) return null;
	const before = state.position.jump;
	if (before?.seq !== jump?.seq || before?.key !== jump?.key) return null;
	return movement(root, state);
}

/** Preserve cached heights even when a jump lands midway through a very tall row. */
function deferredHeight(row: Layout["rows"][number], { position, metrics }: State) {
	if (row.key === position.center) return;
	if (!metrics.width || row.top >= position.top + position.height || row.top + row.height <= position.top)
		return row.height;
}

/** Keep keyed wrappers under one parent to preserve the identity of distant pinned rows. */
function renderList(React: typeof import("react"), props: Props, state: State, root: Ref<HTMLDivElement>) {
	const { index, position, keep } = state;
	const pinned = new Set([...props.pinned, ...keep]);
	const rows = visibleRows(index, position, { ...props, pinned });
	return React.createElement(
		"div",
		{
			"data-virtual-scroll": "",
			"data-virtual-pinned": pinned.size,
			ref: root,
			style: { flex: 1, minHeight: 0, overflowY: "auto", overflowAnchor: "none" },
		},
		<div style={{ position: "relative", height: index.total }}>
			{rows.map((row) => (
				<div
					key={row.key}
					data-key={row.key}
					data-virtual-step=""
					style={{ position: "absolute", top: row.top, left: 0, right: 0, display: "flow-root" }}
				>
					{props.renderRow(row.key, pinned.has(row.key), deferredHeight(row, state))}
				</div>
			))}
		</div>,
	);
}

/** Bind to the host's React instance so virtual rows share the original component tree. */
export function createList(React: typeof import("react")) {
	return class List extends React.Component<Props, State, ReturnType<typeof pending>> {
		state = initial(this.props);
		static getDerivedStateFromProps = project;
		private root = React.createRef<HTMLDivElement>();
		private watcher?: ReturnType<typeof observe>;
		private last = 0;
		componentDidMount() {
			const node = this.root.current;
			if (!node) return;
			this.watcher = observe(node, this.resize, this.retain, this.scroll);
			this.sync();
		}
		getSnapshotBeforeUpdate(_: Props, previous: State) {
			return pending(this.root.current, previous, this.last, this.props.jump);
		}
		componentDidUpdate(_: Props, _state: State, change: ReturnType<typeof pending>) {
			if (change) this.accept(change);
			else this.sync();
		}
		componentWillUnmount() {
			this.watcher?.dispose();
		}
		private sync() {
			if (!this.state.metrics.width || this.state.position.center) this.resize();
			this.watcher?.sync(this.state.position, this.props.onFollow);
			this.last = this.root.current?.scrollTop ?? 0;
		}
		private accept(change: ReturnType<typeof movement>) {
			this.last = this.root.current?.scrollTop ?? 0;
			this.setState(change);
		}
		private scroll = () => {
			const change = pending(this.root.current, this.state, this.last, this.props.jump);
			if (change) this.accept(change);
		};
		private resize = () => {
			if (!this.root.current) return;
			const metrics = measure(this.state.metrics, sample(this.root.current, this.state.position.center));
			if (metrics !== this.state.metrics) this.setState({ metrics });
		};
		private retain = () => {
			if (!this.root.current) return;
			const keep = retained(this.root.current);
			if (keep.size !== this.state.keep.size || [...keep].some((key) => !this.state.keep.has(key)))
				this.setState({ keep });
		};
		render() {
			return renderList(React, this.props, this.state, this.root);
		}
	};
}
