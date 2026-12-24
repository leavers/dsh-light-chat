/** Registry surface needed to publish an immutable renderer substitution. */
type Slots = {
	register(options: { name: string; key: string; priority: number }, component: () => null): () => void;
};

/** Publish a renderer swap without replacing the owning slot entry or its resources. */
export function notifySlots(slots: Slots, name: string, key: string, priority: number): void {
	const release = slots.register({ name, key, priority: -1_000_000 + priority }, () => null);
	try {
		release();
	} catch {
		/* A transient registry change must not invalidate an installed wrapper. */
	}
}
