import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("A synchronous Chat publication at subscribe resolves once and removes the listener", async () => {
	let listeners = 0;
	const node = { kind: "tool-call", location: {}, data: { root: { phase: "start", callId: "choose" } } };
	const source = {
		getSnapshot: () => ({ order: ["pending"], nodes: new Map([["pending", node]]) }),
		subscribe(read) {
			listeners++;
			read();
			return () => {
				listeners--;
			};
		},
	};
	let dispose;
	const context = {
		effect(fn) {
			dispose = fn();
		},
		uiConversation: { binding: () => ({ target: () => source }) },
	};
	const window = {
		__ModuleLoader__: {
			load({ factory }) {
				factory().apply(context);
			},
		},
	};
	const js = await readFile(new URL("./fixture/client.js", import.meta.url), "utf8");
	runInNewContext(js, { window, setTimeout, clearTimeout });
	const rows = await window.loopCheckpoint({ callId: "choose" });
	assert.equal(rows[0].callId, "choose");
	assert.equal(listeners, 0);
	dispose();
	assert.equal(window.loopCheckpoint, undefined);
});
