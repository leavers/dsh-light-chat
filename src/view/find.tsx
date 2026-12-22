import type { FocusEvent, KeyboardEvent } from "react";
import { capture, handoff, returnFocus, withinSearch } from "./origin.ts";

/** Controls and values for the current view. */
type FindProps = {
	zh: boolean;
	query: string;
	search: (s: string) => void;
	select: (n: number) => void;
	pos: number;
	hits: { length: number };
	preserve: (key?: string | readonly string[]) => void;
};

/** Wait for the reader to replace its highlight before restoring a link or range inside it. */
function useOrigin(React: typeof import("react"), preserve: FindProps["preserve"]) {
	const origin = React.useRef<ReturnType<typeof capture> | null>(null);
	const [closing, close] = React.useState<HTMLElement | null>(null);
	// A streaming sibling fills its text node during its layout effect.
	React.useEffect(() => {
		if (!closing) return;
		return returnFocus(closing, origin, () => {
			preserve();
			close(null);
		});
	}, [closing, preserve]);
	return { origin, close };
}

/** Keep keyboard navigation inside the search box, away from the official composer. */
export function createFind(React: typeof import("react")) {
	return function Find({ zh, query, search, select, pos, hits, preserve }: FindProps) {
		const { origin, close } = useOrigin(React, preserve);
		const bind = React.useCallback(
			(input: HTMLInputElement | null) => (input ? handoff(input, preserve) : undefined),
			[preserve],
		);
		const move = (delta: number) => {
			if (hits.length) select((pos + hits.length + delta) % hits.length);
		};
		/** Navigation buttons and the input share one return target until focus leaves search. */
		const controls = {
			"data-virtual-find": "",
			onFocus(event: FocusEvent<HTMLElement>) {
				if (withinSearch(event.currentTarget, event.relatedTarget)) return;
				close(null);
				origin.current = capture(event.currentTarget, event.relatedTarget);
				preserve(origin.current.keys.length ? origin.current.keys : undefined);
			},
			onBlur(event: FocusEvent<HTMLElement>) {
				if (!origin.current || withinSearch(event.currentTarget, event.relatedTarget)) return;
				origin.current = null;
				preserve();
			},
			onKeyDown(event: KeyboardEvent<HTMLElement>) {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Enter" && event.currentTarget instanceof HTMLInputElement) {
					event.preventDefault();
					move(event.shiftKey ? -1 : 1);
				}
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				search("");
				close(event.currentTarget);
			},
		};
		return (
			<>
				<input
					type="search"
					ref={bind}
					{...controls}
					placeholder={zh ? "查找消息与工具结果" : "Find messages and results"}
					aria-label={zh ? "查找" : "Find"}
					value={query}
					onChange={(e) => {
						search(e.currentTarget.value);
						select(0);
					}}
				/>
				{query && (
					<>
						<span>
							{hits.length ? (pos % hits.length) + 1 : 0}/{hits.length}
						</span>
						{[-1, 1].map((delta) => (
							<button
								{...controls}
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
