import { createPanel } from "./panel.tsx";
import { createPreferences, type Settings } from "./preferences.ts";
import { createStream, type Source } from "./stream.ts";

export type { Settings } from "./preferences.ts";

/** Bind the view to the host's React instance without bundling another copy. */
export function createOptions(React: typeof import("react")) {
	const preferences = createPreferences();

	/** Preserve preferences when switching between the native and virtual tabs. */
	function useOptions() {
		const value = React.useSyncExternalStore(preferences.subscribe, preferences.getSnapshot);
		return [value, preferences.change] as const;
	}

	/** Switching sources or settings cancels old timers and samples a fresh projection. */
	function useStream<T>(source: Source<T>, settings: Settings) {
		const stream = React.useMemo(() => createStream(source, settings), [source, settings]);
		return React.useSyncExternalStore(stream.subscribe, stream.getSnapshot);
	}
	return {
		Panel: createPanel(React),
		useOptions,
		useStream,
		subscribe: preferences.subscribe,
		getSnapshot: preferences.getSnapshot,
	};
}
