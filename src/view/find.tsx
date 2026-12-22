/** Controls and values for the current view. */
type FindProps = {
	zh: boolean;
	query: string;
	search: (s: string) => void;
	select: (n: number) => void;
	pos: number;
	hits: { length: number };
};
/** Restore only an editor that is still mounted in the same conversation. */
function restore(target: { node: HTMLElement; range?: Range } | null) {
	if (target?.node.isConnected) {
		target.node.focus({ preventScroll: true });
		if (target.range && target.node.contains(target.range.startContainer)) {
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(target.range);
		}
	}
}
/** Keep keyboard navigation inside the search box, away from the official composer. */
export function createFind(React: typeof import("react")) {
	return function Find({ zh, query, search, select, pos, hits }: FindProps) {
		const origin = React.useRef<{ node: HTMLElement; range?: Range }>(null);
		const move = (delta: number) => {
			if (hits.length) select((pos + hits.length + delta) % hits.length);
		};
		return (
			<>
				<input
					type="search"
					onFocus={(event) => {
						const node = event.relatedTarget;
						const selection = window.getSelection();
						if (node instanceof HTMLElement && !node.closest(".vc-bar"))
							origin.current = {
								node,
								range:
									selection?.rangeCount && node.contains(selection.anchorNode)
										? selection.getRangeAt(0).cloneRange()
										: undefined,
							};
					}}
					placeholder={zh ? "查找消息与工具结果" : "Find messages and results"}
					aria-label={zh ? "查找" : "Find"}
					value={query}
					onChange={(e) => {
						search(e.currentTarget.value);
						select(0);
					}}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing) return;
						if (e.key === "Enter") {
							e.preventDefault();
							move(e.shiftKey ? -1 : 1);
						}
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							search("");
							restore(origin.current);
							origin.current = null;
						}
					}}
				/>
				{query && (
					<>
						<span>
							{hits.length ? (pos % hits.length) + 1 : 0}/{hits.length}
						</span>
						{[-1, 1].map((delta) => (
							<button
								className="vc-btn"
								key={delta}
								type="button"
								disabled={!hits.length}
								onClick={() => move(delta)}
								aria-label={delta < 0 ? (zh ? "上一条" : "Previous") : zh ? "下一条" : "Next"}
							>
								{delta < 0 ? "↑" : "↓"}
							</button>
						))}
					</>
				)}
			</>
		);
	};
}
