import type { Source } from "../options/stream.ts";
import type { Activity } from "./guards.ts";
/** Only the session's existing pagination operations are used. */
export type History = Source<Activity & { hasMore: boolean; historyLoadStatus: string }> & {
	loadOlder(): Promise<void>;
	consumeOlder(): boolean;
};
/** A deferred page might have been requested before switching away from Chat. */
export function createHistory(React: typeof import("react")) {
	return function Earlier({ session, zh }: { session: History; zh: boolean }) {
		const state = React.useSyncExternalStore(
			React.useCallback((listener) => session.subscribe(listener), [session]),
			() => session.getSnapshot(),
		);
		const [failed, report] = React.useState(false);
		if (!state.hasMore && state.historyLoadStatus !== "pendingConsumption") return null;
		const retry = failed || state.historyLoadStatus === "error";
		/** Consume only on explicit user action and surface failed reads. */
		async function load() {
			report(false);
			try {
				if (session.getSnapshot().historyLoadStatus === "pendingConsumption") session.consumeOlder();
				else await session.loadOlder();
			} catch {
				report(true);
			}
		}
		return (
			<button
				type="button"
				className="vc-btn"
				disabled={state.historyLoadStatus === "loading"}
				onClick={load}
			>
				{retry ? (zh ? "重试加载" : "Retry loading") : zh ? "加载更早" : "Load earlier"}
			</button>
		);
	};
}
