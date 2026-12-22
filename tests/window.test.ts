import { strict as assert } from "node:assert";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { layout, visibleRows } from "../src/window/layout.ts";
import { measure } from "../src/window/measure.ts";
import { locate } from "../src/window/position.ts";

test("the list bundles without a runtime React import", async () => {
	const result = await build({
		entryPoints: ["src/window/list.tsx"],
		bundle: true,
		write: false,
		format: "esm",
		metafile: true,
		logLevel: "silent",
	});
	assert.deepEqual(
		Object.values(result.metafile.outputs).flatMap((output) => output.imports),
		[],
	);
	assert.ok(Object.keys(result.metafile.inputs).every((input) => input.startsWith("src/window/")));
});

async function browserFixture(modules: string) {
	const source = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {createList} from './src/window/list.tsx';
    const root=createRoot(document.querySelector('main'));
    const List=createList(React);
    const props={overscan:1,inner:3,pinned:new Set(['170']),jump:null,
      onFollow:b=>window.follow=b,follow:true,
      renderRow:key=>key==='480' ? React.createElement('section',{style:{height:6000}},
        React.createElement('mark',{'data-virtual-hit':'',style:{display:'block',position:'relative',top:window.hitOffset??4200,height:20}},'match')) :
        React.createElement('button',{style:{height:(key%3+1)*40}},'step '+key)};
    window.show=(count,jump=null)=>{
      const groups=[{id:'a',keys:Array.from({length:count},(_,i)=>String(i))}];
      flushSync(()=>root.render(React.createElement(List,{...props,groups,jump})));
    };
    show(1000);
    window.list=document.querySelector('[data-virtual-scroll]');
    window.row=i=>document.querySelector('[data-key="'+i+'"]');
  `;
	const result = await build({
		nodePaths: [modules],
		stdin: { resolveDir: process.cwd(), contents: source },
		write: false,
		bundle: true,
	});
	return result.outputFiles[0].text;
}

const { CHROMIUM_PATH, VIRTUAL_CHAT_REACT_MODULES } = process.env;
test(
	"a same-frame append cannot override an upward scroll or unmount focused and selected rows",
	{
		skip: !(CHROMIUM_PATH && VIRTUAL_CHAT_REACT_MODULES),
	},
	async (t) => {
		assert.ok(VIRTUAL_CHAT_REACT_MODULES);
		const browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
		t.after(() => browser.close());
		const page = await browser.newPage();
		page.setDefaultTimeout(3000);
		await page.setContent(
			'<body style="margin:0"><main style="height:300px;display:flex;flex-direction:column"></main>',
		);
		await page.addScriptTag({ content: await browserFixture(VIRTUAL_CHAT_REACT_MODULES) });
		await page.waitForFunction("follow && list.scrollTop + 300 === list.scrollHeight");
		await page.evaluate("list.parentElement.style.height='500px'");
		await page.waitForFunction("follow && list.scrollTop + 500 === list.scrollHeight && row(990)");
		await page.evaluate("list.parentElement.style.height='300px'");
		await page.waitForFunction("follow && list.scrollTop + 300 === list.scrollHeight");
		await page.evaluate("list.scrollTop=3500;show(1020)");
		await page.waitForFunction("!follow && list.scrollTop < 4000 && row(44)");
		await page.evaluate(`show(1020,{key:'351',seq:1})`);
		await page.waitForFunction("row(351)?.getBoundingClientRect().top === 130");
		await page.evaluate(
			"row(351).firstChild.focus();getSelection().selectAllChildren(row(352));list.scrollTop=500",
		);
		await page.waitForFunction("row(6)");
		assert.equal(await page.evaluate("document.activeElement.innerText"), "step 351");
		assert.equal(await page.evaluate("String(getSelection())"), "step 352");
		await page.evaluate("getSelection().removeAllRanges();document.activeElement.blur()");
		await page.waitForFunction("!row(351) && !row(352) && row(170)");
		await page.evaluate(`show(1020,{key:'$end',seq:2})`);
		await page.waitForFunction("follow && list.scrollTop + 300 === list.scrollHeight && row(1019)");
		await page.evaluate(`show(1020,{key:'480',seq:3})`);
		await page.waitForFunction(
			"!follow && document.querySelector('mark')?.getBoundingClientRect().top === 140",
		);
		await page.evaluate(`show(1025,{key:'480',seq:3})`);
		await page.waitForFunction("document.querySelector('mark')?.getBoundingClientRect().top === 140");
		await page.evaluate(`window.hitOffset=10;show(1025,{key:'480',seq:4})`);
		assert.equal(await page.evaluate("document.querySelector('mark').getBoundingClientRect().top"), 140);
		await page.evaluate(`list.scrollTop=500;show(1030,{key:'480',seq:4})`);
		await page.waitForFunction("row(6) && !row(480)");
	},
);

test("a match near the first line survives row measurements until the reader scrolls away", () => {
	const index = layout([turn("t", 4)], new Map([["t-1", 2500]]));
	const screen = { height: 300, follow: true, jump: { key: "t-1", seq: 1 } };
	const measured = { ...screen, mark: { key: "t-1", offset: 100 } };
	const match = locate(index, measured, locate(index, screen));
	assert.equal(match.top, 30);
	const manual = locate(index, measured, match, 830);
	assert.equal(locate(index, measured, manual).top, 830);
});

test("measurements are bounded, refresh on width changes and survive hidden tabs", () => {
	const old = new Map(turn("old", 5000).keys.map((key) => [key, 60]));
	const batch = { width: 640, height: 300, rows: new Map([["new", 37.5]]) };
	const next = measure({ ...batch, rows: old }, batch);
	assert.equal(next.rows.get("new"), 37.5);
	assert.equal(next.rows.has("old-0"), false);
	assert.equal(next.rows.get("old-4999"), 60);
	assert.ok(next.rows.size <= 1024);
	assert.deepEqual(measure(next, { ...batch, width: 0, height: 0, rows: new Map() }), next);
	const narrow = measure(next, { ...batch, width: 400, rows: new Map([["new", 56]]) });
	assert.deepEqual([...narrow.rows], [["new", 56]]);
});

test("reading survives prepends, resizes and streamed updates until the reader returns to the bottom", () => {
	const screen = { height: 90, follow: true, jump: null };
	const heights = new Map([
		["one", 120],
		["two", 100],
		["three", 150],
	]);
	const initial = layout([{ id: "t", keys: ["one", "two", "three"] }], heights);
	const bottom = locate(initial, screen);
	assert.equal(bottom.top, 280);
	const reading = locate(initial, screen, bottom, 130);
	assert.equal(reading.atBottom, false);
	heights.set("one", 210);
	heights.set("before", 50);
	const next = layout([{ id: "t", keys: ["before", "one", "two", "three", "four"] }], heights);
	const preserved = locate(next, { ...screen, height: 100 }, reading);
	assert.equal(preserved.top, 270);
	assert.equal(locate(next, screen, bottom).top, 500);
	assert.equal(locate(next, { ...screen, follow: false }, bottom).top, 420);
});

test("jumps center the measured target once, respect manual movement and resume following on $end", () => {
	const index = layout([turn("a", 8)], new Map());
	const screen = { height: 100, follow: true, jump: { key: "a-3", seq: 1 } };
	const result = locate(index, screen);
	assert.equal(result.top, 230);
	const resized = layout([turn("a", 8)], new Map([["a-3", 180]]));
	const centered = locate(resized, screen, result);
	assert.equal(centered.top, 280);
	const read = locate(resized, screen, centered, 100);
	assert.equal(locate(resized, screen, read).top, 100);
	const repeated = locate(resized, { ...screen, jump: { key: "a-3", seq: 2 } }, read);
	assert.equal(repeated.top, 280);
	const end = locate(resized, { ...screen, jump: { key: "$end", seq: 2 } }, repeated);
	assert.equal(end.top, 640);
	const more = layout([turn("a", 12)], new Map());
	assert.equal(locate(more, { ...screen, jump: null }, end).top, 860);
});

test("Latest reaches the measured end even with automatic following disabled, without following future rows", () => {
	const screen = { height: 100, follow: false, jump: { key: "$end", seq: 1 } };
	const initial = locate(layout([turn("x", 20)], new Map()), screen);
	const heights = new Map([["x-19", 500]]);
	const measured = locate(layout([turn("x", 20)], heights), screen, initial);
	assert.equal(measured.top, 1920);
	assert.equal(locate(layout([turn("x", 21)], heights), screen, measured).top, 1920);
});

function turn(id: string, count = 1000) {
	return { id, keys: Array.from({ length: count }, (_, i) => `${id}-${i}`) };
}

const groups = ["a", "b", "c", "d", "e"].map((id) => turn(id));
const options = { overscan: 1, inner: 1, pinned: new Set(["e-12", "c-500", "unknown"]) };

test("long turns and history have independent preload bounds, including remote pins in document order", () => {
	const index = layout(groups, new Map());
	const middle = index.positions.get("c-500");
	assert.ok(middle);
	const view = { top: middle.top, height: 1 };
	const keys = (extra: Partial<typeof options>) =>
		visibleRows(index, view, { ...options, ...extra }).map((row) => row.key);
	assert.deepEqual(keys({}), ["b-998", "b-999", "c-499", "c-500", "c-501", "d-0", "d-1", "e-12"]);
	assert.deepEqual(keys({ overscan: 0 }), ["c-499", "c-500", "c-501", "e-12"]);
	assert.deepEqual(keys({ inner: 0 }), ["b-999", "c-500", "d-0", "e-12"]);
});
