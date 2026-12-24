// Only presentation choices live here. Never persist diagnostics or session data.
const key = "dsh-light-chat:settings:v1";
/** Browsers can throw even while resolving window.localStorage. */
type Local = () => Pick<Storage, "getItem" | "setItem">;

export const defaults = {
	overscan: 1,
	inner: 3,
	follow: true,
	batchMs: 33,
	hiddenMs: 250,
	preview: 0,
	offscreen: true,
	hud: false,
	adaptive: false,
	threshold: 60,
	idleFold: false,
	media: true,
	autoReturn: false,
	historyWindow: true,
};
/** A complete snapshot, including opt-in display changes. */
export type Settings = typeof defaults;
/** Partial edits preserve unrelated settings when presets are combined. */
export type Change = (patch: Partial<Settings>) => void;

export const presets = {
	compact: { overscan: 0, inner: 1, offscreen: true, media: true },
	smooth: { batchMs: 16, hiddenMs: 500 },
	off: {
		batchMs: 0,
		hiddenMs: 0,
		preview: 0,
		offscreen: false,
		media: false,
		hud: false,
		adaptive: false,
		idleFold: false,
		autoReturn: false,
		historyWindow: false,
	},
} satisfies Record<string, Partial<Settings>>;

// Use the same bounds on disk and in the editor. Zero disables each optional delay.
export const bounds = {
	overscan: [0, 100],
	inner: [0, 100],
	batchMs: [0, 250],
	hiddenMs: [0, 5000],
	preview: [0, 100000],
	threshold: [10, 1000],
} as const;

/** Allowlist known keys and sanitize each value without coercion. */
function normalize(raw: unknown): Settings {
	const result = { ...defaults };
	if (!raw || typeof raw !== "object") return result;
	for (const field of Object.keys(defaults) as (keyof Settings)[]) {
		const value: unknown = Object.hasOwn(raw, field) ? Reflect.get(raw, field) : undefined;
		if (field in bounds) {
			const [min, max] = bounds[field as keyof typeof bounds];
			if (typeof value === "number" && Number.isFinite(value))
				Object.assign(result, { [field]: Math.min(max, Math.max(min, Math.trunc(value))) });
		} else if (typeof value === "boolean") Object.assign(result, { [field]: value });
	}
	return result;
}

/** Discard oversized records before attempting to parse them. */
function read(storage: Local) {
	try {
		const value = storage().getItem(key);
		if (value && value.length <= 4096) return normalize(JSON.parse(value));
	} catch {
		/* Restricted storage or corrupt JSON. Keep the view available. */
	}
	return { ...defaults };
}

/** Share choices across sibling views even when disk storage is blocked. */
export function createPreferences(storage: Local = () => window.localStorage) {
	let settings = read(storage);
	const listeners = new Set<() => void>();
	return {
		getSnapshot: () => settings,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		change(patch: Partial<Settings>) {
			settings = normalize({ ...settings, ...patch });
			try {
				storage().setItem(key, JSON.stringify(settings));
			} catch {
				/* In-memory choices still apply. */
			}
			for (const notify of listeners) notify();
		},
	};
}
