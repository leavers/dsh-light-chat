/** DSH enforces engines.dsh at activation. Also reject incompatible client capabilities. */
export function available(version: string, capabilities: boolean) {
	return version === "0.3.0-rc.4" && capabilities;
}
/** Only an open, quiescent session can leave the reader automatically. */
export type Activity = {
	running: boolean;
	openState: string;
	pendingSubmissions: readonly unknown[];
	awaitingFirstTurn: boolean;
};
/** Missing state always requires a manual tab change. */
export function canReturn(optIn: boolean, state?: Activity) {
	return (
		optIn &&
		state?.openState === "open" &&
		state.running === false &&
		state.awaitingFirstTurn === false &&
		state.pendingSubmissions?.length === 0
	);
}
