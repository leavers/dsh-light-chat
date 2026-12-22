// Test-only client. Read the public Chat projection, independently of both renderers.
function row({ kind, location, visibility, data }) {
	const owner = { kind, visibility, turn: location.turn?.turn, step: location.step?.step };
	if (kind === "tool-call") {
		const { callId, name, phase, argsRaw, call, content, isError } = data.root;
		return { ...owner, callId, name, phase, args: call?.argsRaw ?? argsRaw, content, isError };
	}
	if (kind === "assistant-step") {
		const blocks = data.blocks.map(({ kind, text, callId }) => ({ kind, text, callId }));
		return { ...owner, status: data.status, blocks };
	}
	if (kind === "manual-compaction") {
		return { ...owner, name: data.command.name, outcome: data.command.outcome, compacted: !!data.compaction };
	}
	return { ...owner, messageId: data.messageId, source: data.source, content: data.content };
}

function matches(node, { text, status, callId }) {
	if (callId) return node.callId === callId && node.phase === "start";
	return node.status === status && node.blocks?.some((block) => block.text === text);
}

// The only clock here guards a hung test. Publication of the named event releases the barrier.
function checkpoint(source, target) {
	let stop;
	let timeout;
	return new Promise((resolve, reject) => {
		timeout = setTimeout(() => {
			reject(new Error(`Missing Chat checkpoint ${JSON.stringify(target)}`));
		}, 10000);
		function read() {
			const snapshot = source.getSnapshot();
			if (!snapshot) return;
			const rows = snapshot.order.map((key) => row(snapshot.nodes.get(key)));
			const match = rows.find((node) => matches(node, target));
			if (!match) return;
			if (
				match.status === "settled" &&
				!rows.some((node) => node.kind === "turn-tail" && node.turn === match.turn)
			)
				return;
			resolve(rows);
		}
		stop = source.subscribe(read);
		read();
	}).finally(() => {
		clearTimeout(timeout);
		stop?.();
	});
}

window.__ModuleLoader__.load({
	id: "local-loop",
	factory() {
		return {
			inject: ["uiConversation"],
			apply(ctx) {
				ctx.effect(() => {
					window.loopCheckpoint = (target) =>
						checkpoint(ctx.uiConversation.binding("loop").target("chat"), target);
					return () => {
						delete window.loopCheckpoint;
					};
				});
			},
		};
	},
});
