import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const client = (await build({ entryPoints: ["src/client.tsx"], bundle: true, format: "iife", write: false }))
	.outputFiles[0].text;

function host() {
	const slots = new Map<string, unknown[]>([
		["conversation.view", [{ options: { id: "chat" }, module: "@deepseek-ai/dsh-client-ui-chat" }]],
		["conversation.composer.bar", [{ options: {}, module: "@deepseek-ai/dsh-client-ui-conversation" }]],
		["targets", [{ target: "chat", create() {} }]],
	]);
	const listeners = new Map<string, Set<() => void>>();
	const cleanups: (() => void)[] = [];
	const subscribe = (key: string, fn: () => void) => {
		const set = listeners.get(key) ?? new Set();
		listeners.set(key, set);
		set.add(fn);
		return () => set.delete(fn);
	};
	const publish = (key: string) => {
		for (const fn of listeners.get(key) ?? []) fn();
	};
	const effect = (fn: () => () => void) => cleanups.push(fn());
	const views = new Set<unknown>();
	const ctx = {
		effect,
		locale: { register: () => () => {}, bind: () => () => "Light Chat" },
		sessions: { binding: () => undefined },
		uiConversation: {
			binding: () => undefined,
			views: {
				entries: () => slots.get("targets") ?? [],
				subscribe: (fn: () => void) => subscribe("targets", fn),
			},
		},
		slots: {
			inject: (_name: string, fn: () => () => void) => effect(fn),
			subscribe,
			entriesOfSlot: (key: string) => slots.get(key) ?? [],
			register: ({ name }: { name: string }, view: unknown) => {
				views.add(view);
				publish(name);
				return () => {
					views.delete(view);
					publish(name);
				};
			},
		},
	};
	return {
		ctx,
		views,
		slots,
		publish,
		dispose: () => {
			for (const stop of cleanups.reverse()) stop();
		},
		listeners,
	};
}

function load(h: ReturnType<typeof host>) {
	const React = { Component: class {}, memo: (fn: unknown) => fn, useSyncExternalStore() {} };
	const window = {
		__DSH_BOOT__: { release: { version: "0.3.0-rc.4" } },
		__ModuleLoader__: {
			load({ factory }: { factory: (require: () => unknown) => { apply(ctx: unknown): void } }) {
				factory(() => React).apply(h.ctx);
			},
		},
	};
	runInNewContext(client, { window });
}

test("the client only contributes a tab while the official Chat tab, target builder and composer are live", () => {
	for (const key of ["conversation.view", "targets", "conversation.composer.bar"]) {
		const h = host();
		const saved = h.slots.get(key) ?? [];
		h.slots.delete(key);
		load(h);
		assert.equal(h.views.size, 0, key);
		h.slots.set(key, saved);
		h.publish(key);
		h.publish(key);
		assert.equal(h.views.size, 1, key);
		h.slots.delete(key);
		h.publish(key);
		assert.equal(h.views.size, 0, key);
		h.slots.set(key, saved);
		h.publish(key);
		assert.equal(h.views.size, 1, key);
		h.dispose();
		h.publish(key);
		assert.equal(h.views.size, 0, key);
		for (const set of h.listeners.values()) assert.equal(set.size, 0);
	}
});

test("a failed slot registration releases every capability listener", () => {
	const h = host();
	h.ctx.slots.register = () => {
		throw Error("registration failed");
	};
	assert.throws(() => load(h), /registration failed/);
	for (const set of h.listeners.values()) assert.equal(set.size, 0);
});

test("replacement occupants and incomplete builders leave no tab", () => {
	for (const [key, value] of [
		["conversation.view", { options: { id: "chat" }, module: "other" }],
		["conversation.composer.bar", { options: {}, module: "other" }],
		["targets", { target: "chat" }],
	] as const) {
		const h = host();
		h.slots.set(key, [value]);
		load(h);
		assert.equal(h.views.size, 0, key);
		h.dispose();
	}
});

const { CHROMIUM_PATH, LIGHT_CHAT_REACT_MODULES } = process.env;
async function browserFixture(modules: string) {
	const result = await build({
		nodePaths: [modules],
		write: false,
		bundle: true,
		stdin: {
			resolveDir: process.cwd(),
			contents: `
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {flushSync} from 'react-dom';
 const h=(${host.toString()})();
 const scope={};
 const input={draft:'',attachmentIds:[],occurrences:[],phase:'plain',queue:[]};
 const pending=new Map();
 const idle={running:false,openState:'open',pendingSubmissions:[],awaitingFirstTurn:false};
 const chat={order:[],nodes:new Map(),legacy:{runningCalls:[],partial:null}};
 const source=getSnapshot=>({getSnapshot,subscribe:()=>()=>{}});
 let state,session,snapshot,openTurn;
 const binding={ctx:scope,session:source(()=>session)};
 const target=source(()=>snapshot);
 h.ctx.sessions.binding=()=>binding;
 h.ctx.uiConversation.binding=()=>({target:()=>target,openTurn:source(()=>openTurn)});
 h.ctx.uiSession={pendingInteractions:source(()=>pending)};
 h.ctx.conversation={input:{for:ctx=>{if(ctx!==scope)throw Error('wrong session');return {state:source(()=>state)};}}};
 window.__DSH_BOOT__={release:{version:'0.3.0-rc.4'}};
 window.__ModuleLoader__={load:({factory})=>factory(()=>React).apply(h.ctx)};
 const root=createRoot(document.querySelector('main'));
 let clicks=0;
 document.querySelector('[role=tab]').onclick=()=>clicks++;
 let key=0;
 window.trial=async (options={})=>{
  clicks=0;pending.clear();
  if(options.pending)pending.set('here',options.pending);
  openTurn=options.openTurn;
  state=options.unknown?undefined:{...input,...options.input};
  snapshot=options.loading?undefined:{...chat,...options.chat};
  if(options.noLegacy&&snapshot)delete snapshot.legacy;
  session=idle;
  const View=[...h.views][0];
  const render=()=>flushSync(()=>root.render(React.createElement(View,{sessionId:'here',key,useInput:sel=>sel(state)})));
  key++;render();
  if(options.loading)return document.querySelector('main').textContent;
  session={...idle,get hasMore(){throw Error('synthetic reader render failure')}};
  render();
  await Promise.resolve();
  const alert=document.querySelector('[role=alert]')?.textContent;
  const automatic=clicks;
  document.querySelector('[data-virtual-back]').click();
  return {alert,automatic,clicks};
 };
 `,
		},
	});
	return result.outputFiles[0].text;
}

test(
	"reader crashes never auto-return over a draft or pending interaction",
	{
		skip: !(CHROMIUM_PATH && LIGHT_CHAT_REACT_MODULES),
	},
	async (t) => {
		assert.ok(LIGHT_CHAT_REACT_MODULES);
		const browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
		t.after(() => browser.close());
		const page = await browser.newPage();
		await page.route("http://fixture.test/", (route) =>
			route.fulfill({
				contentType: "text/html",
				body: '<div data-phase="active"><div data-conversation-tabs><button role="tab" aria-selected="false">Chat</button></div><main></main></div>',
			}),
		);
		await page.goto("http://fixture.test/");
		await page.evaluate(() =>
			localStorage.setItem("dsh-light-chat:settings:v1", JSON.stringify({ autoReturn: true })),
		);
		await page.addScriptTag({ content: await browserFixture(LIGHT_CHAT_REACT_MODULES) });
		await page.addScriptTag({ content: client });
		assert.match(await page.evaluate("trial({loading:true})"), /Loading session/);
		const run = (option: unknown) =>
			page.evaluate<{ alert: string; automatic: number; clicks: number }>(`trial(${JSON.stringify(option)})`);
		for (const option of [
			{ input: { draft: "unsent" } },
			{ input: { draft: " " } },
			{ input: { attachmentIds: ["file"] } },
			{ input: { queue: [{}] } },
			{ input: { occurrences: [{}] } },
			...["claimed", "adjudicating", "sending", "submitting"].map((phase) => ({ input: { phase } })),
			{ pending: "approval" },
			{ pending: "question" },
			{ openTurn: 1 },
			{ chat: { legacy: { runningCalls: [{}], partial: null } } },
			{ unknown: true },
		]) {
			const result = await run(option);
			assert.equal(result.automatic, 0, JSON.stringify(option));
			assert.equal(result.clicks, 1);
			assert.match(result.alert, /manual/i);
		}
		assert.equal((await run({})).automatic, 1);
		assert.equal((await run({ noLegacy: true })).automatic, 1);
	},
);
