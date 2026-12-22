import { strict as assert } from "node:assert";
import { type TestContext, test } from "node:test";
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

const { CHROMIUM_PATH, VIRTUAL_CHAT_REACT_MODULES } = process.env;
const browserOptions = { skip: !(CHROMIUM_PATH && VIRTUAL_CHAT_REACT_MODULES) };

async function mount(t: TestContext, fixture: string) {
	assert.ok(VIRTUAL_CHAT_REACT_MODULES);
	const source = `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {createList} from './src/window/list.tsx';
    const root=createRoot(document.querySelector('main'));
    const List=createList(React);
    window.row=i=>document.querySelector('[data-key="'+i+'"]');
    ${fixture}
    window.list=document.querySelector('[data-virtual-scroll]');
  `;
	const result = await build({
		nodePaths: [VIRTUAL_CHAT_REACT_MODULES],
		stdin: { resolveDir: process.cwd(), contents: source },
		write: false,
		bundle: true,
	});
	const browser = await chromium.launch({ executablePath: CHROMIUM_PATH });
	t.after(() => browser.close());
	const page = await browser.newPage();
	page.setDefaultTimeout(3000);
	await page.setContent(
		'<body style="margin:0"><main style="height:300px;display:flex;flex-direction:column"></main>',
	);
	await page.addScriptTag({ content: result.outputFiles[0].text });
	return page;
}

const listFixture = `
    const props={overscan:1,inner:3,pinned:new Set(['170']),jump:null,
      onFollow:b=>window.follow=b,follow:true,
      renderRow:(key,retained)=>key==='480' ? React.createElement('section',{style:{height:6000}},
        React.createElement('mark',{'data-virtual-hit':'',style:{display:'block',position:'relative',top:window.hitOffset??4200,height:20}},'match')) :
        React.createElement('button',{'data-retained':retained,style:{height:(key%3+1)*40}},'step '+key)};
    window.show=(count,jump=null)=>{
      const groups=[{id:'a',keys:Array.from({length:count},(_,i)=>String(i))}];
      flushSync(()=>root.render(React.createElement(List,{...props,groups,jump})));
    };
    show(1000);
  `;

test(
	"a same-frame append cannot override an upward scroll or unmount focused and selected rows",
	browserOptions,
	async (t) => {
		const page = await mount(t, listFixture);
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
		assert.equal(await page.evaluate("list.dataset.virtualPinned"), "3");
		assert.deepEqual(await page.evaluate("[170,351,352,6].map(i=>row(i).firstChild.dataset.retained)"), [
			"true",
			"true",
			"true",
			"false",
		]);
		await page.evaluate("row(170).firstChild.focus({preventScroll:true})");
		await page.waitForFunction("!row(351)");
		assert.equal(await page.evaluate("list.dataset.virtualPinned"), "2");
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

const entryFixture = `
    import {createEntry} from './src/view/entry.tsx';
    import {defaults} from './src/options/preferences.ts';
    const Entry=createEntry(React);
    window.show=(rows,options={})=>{
      const settings={...defaults,idleFold:true,offscreen:false,...options};
      const groups=[{id:'a',keys:Object.keys(rows)}];
      const pinned=new Set(groups[0].keys.filter(key=>rows[key].running));
      flushSync(()=>root.render(React.createElement(List,{
        groups,pinned,overscan:1,inner:5,jump:null,follow:false,onFollow:()=>{},
        renderRow:(key,retained,deferredHeight)=>React.createElement(Entry,{
          row:rows[key],older:rows[key].older,hit:rows[key].hit,retained,deferredHeight,settings,zh:false
        })
      })));
    };
    window.answer={kind:'assistant',text:'**answer**'};
    show({a:answer});
  `;

test(
	"idle folding waits for the focused link and selected reply to be released",
	browserOptions,
	async (t) => {
		const page = await mount(t, entryFixture);
		await page.evaluate(`
      window.turn=older=>show({a:{...answer,older},b:{...answer,older,text:'[link](https://example.org)'},
        c:{kind:'tool',running:true,text:'hidden'}});
      turn(false);
      row('b').querySelector('a').focus();
      window.selected=row('a').querySelector('strong').firstChild;
      getSelection().setBaseAndExtent(selected,0,selected,6);
    `);
		await page.waitForFunction("list.dataset.virtualPinned==='3'");
		await page.evaluate("turn(true)");
		assert.equal(
			await page.evaluate("getSelection().anchorNode===selected && String(getSelection())"),
			"answer",
		);
		assert.equal(await page.evaluate("document.activeElement.textContent"), "link");
		assert.equal(await page.evaluate("row('c').querySelector('[aria-expanded]').ariaExpanded"), "false");
		await page.evaluate("getSelection().removeAllRanges();document.activeElement.blur()");
		await page.waitForFunction("!document.querySelector('.vc-md') && list.dataset.virtualPinned==='1'");
	},
);

test("finishing a selected stream defers Markdown until release", browserOptions, async (t) => {
	const page = await mount(t, entryFixture);
	await page.evaluate(`
      show({a:{...answer,running:true}});
      window.selected=row('a').querySelector('.vc-body').firstChild;
      getSelection().setBaseAndExtent(selected,2,selected,8);
      show({a:{...answer,text:'**answer** plus'}});
    `);
	assert.equal(
		await page.evaluate("getSelection().anchorNode===selected && String(getSelection())"),
		"answer",
	);
	assert.equal(await page.locator(".vc-body").textContent(), "**answer** plus");
	await page.evaluate("getSelection().removeAllRanges()");
	await page.waitForFunction("row('a').querySelector('strong')?.textContent==='answer'");
});

test("manual collapse cannot hide a reply after reset or a failed tool", browserOptions, async (t) => {
	const page = await mount(t, entryFixture);
	await page.evaluate(`
      window.items={a:{...answer,older:true},b:{kind:'tool',text:'pending',running:true}};
      show(items);
    `);
	for (const key of ["a", "b"]) {
		const button = page.locator(`[data-key="${key}"] [aria-expanded]`);
		await button.click();
		assert.equal(await button.getAttribute("aria-expanded"), "true");
		await button.click();
		assert.equal(await button.getAttribute("aria-expanded"), "false");
	}
	await page.evaluate(`show({...items,b:{kind:'error',text:'failed'}},{idleFold:false})`);
	assert.deepEqual(await page.locator(".vc-md,.vc-body").allTextContents(), ["answer", "failed"]);
});

test(
	"preloaded diffs wait for visibility, focus, search or disabling offscreen mode",
	browserOptions,
	async (t) => {
		const page = await mount(t, entryFixture);
		await page.evaluate(`
      window.diff='~~~diff\\n'+'+hello\\n'.repeat(100)+'~~~';
      window.first={kind:'assistant',text:diff};
      show({a:first});
    `);
		await page.waitForFunction("parseFloat(list.firstChild.style.height)>1000");
		await page.evaluate(`
      window.reads=[];
      const lazy=key=>({kind:'assistant',get text(){reads.push(key);return diff}});
      window.items={a:first,b:lazy('b'),c:lazy('c'),d:lazy('d'),e:lazy('e')};
      show(items,{offscreen:true});
    `);
		assert.equal(await page.locator("article").count(), 5);
		assert.deepEqual(await page.evaluate("reads"), []);
		await page.evaluate("row('c').querySelector('button').focus({preventScroll:true})");
		await page.waitForFunction("row('c').querySelector('code')");
		await page.evaluate(`show({...items,d:{...answer,hit:{offset:2,length:6}}},{offscreen:true})`);
		assert.equal(await page.locator("mark").textContent(), "answer");
		await page.evaluate("list.scrollTop=row('b').offsetTop");
		await page.waitForFunction(
			"row('b').offsetHeight>1000 && row('c').offsetTop===row('b').offsetTop+row('b').offsetHeight",
		);
		assert.equal(await page.locator('[data-key="b"] code').textContent(), "+hello\n".repeat(100).trimEnd());
		assert.equal(await page.evaluate("reads.includes('e')"), false);
		await page.evaluate("show(items,{offscreen:false})");
		assert.equal(await page.locator("code").count(), 5);
	},
);

test(
	"returning midway through a measured long row mounts its body at the saved offset",
	browserOptions,
	async (t) => {
		const page = await mount(t, entryFixture);
		await page.evaluate(`
      const rows={lead:{kind:'assistant',text:'~~~js\\n'+'line\\n'.repeat(100)+'~~~'}};
      for(let i=0;i<100;i++) rows['x'+i]=answer;
      show(rows,{offscreen:true});
    `);
		await page.waitForFunction("row('x0').offsetTop>1000");
		await page.evaluate("list.scrollTop=list.scrollHeight");
		await page.waitForFunction("!row('lead') && row('x99')");
		await page.evaluate("list.scrollTop=500");
		await page.waitForFunction("row('lead')?.querySelector('code') && row('lead').offsetHeight>1000");
		assert.equal(await page.evaluate("list.scrollTop"), 500);
		assert.equal(await page.locator("code").textContent(), "line\n".repeat(100).trimEnd());
	},
);

test("preview can be disabled, searched beyond the cut and expanded in place", browserOptions, async (t) => {
	const page = await mount(t, entryFixture);
	await page.evaluate(`
      window.preview=(preview,hit)=>show({a:{kind:'user',text:'abc🐋suffix',hit}},{preview});
      preview(4);
    `);
	const body = page.locator(".vc-body");
	assert.equal(await body.textContent(), "abc");
	await page.evaluate("preview(0)");
	assert.equal(await body.textContent(), "abc🐋suffix");
	await page.evaluate("preview(4,{offset:5,length:6})");
	assert.equal(await body.locator("mark").textContent(), "suffix");
	await page.evaluate("preview(4)");
	await page.getByRole("button", { name: /Show all/ }).click();
	assert.equal(await body.textContent(), "abc🐋suffix");
});

test("Markdown preserves ordered list starts and table source alignment", browserOptions, async (t) => {
	const page = await mount(t, entryFixture);
	const table = "| Col | Value |\n|---|---|\n| a | <script> |";
	await page.evaluate(`show({a:{...answer,text:${JSON.stringify(`4. four\n5. five\n\n${table}`)}}})`);
	assert.equal(await page.locator("ol").getAttribute("start"), "4");
	assert.equal(await page.locator("pre").textContent(), table);
	assert.equal(await page.locator("article script").count(), 0);
	const inline = "`a < b && c` and \\* plus `&lt;`";
	await page.evaluate(`show({a:{...answer,text:${JSON.stringify(inline)}}})`);
	assert.equal(await page.locator(".vc-md").textContent(), "a < b && c and * plus &lt;");
});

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

test("a temporarily missing highlight during streaming cannot replay a dismissed jump", () => {
	const index = layout([turn("t", 100)], new Map());
	const screen = { height: 400, follow: true, jump: { key: "t-99", seq: 1 } };
	const initial = locate(index, screen);
	const read = locate(index, screen, initial, 0);
	const scanning = locate(index, { ...screen, jump: null }, read);
	const resumed = locate(index, screen, scanning);
	assert.equal(resumed.top, 0);
	assert.equal(locate(index, { ...screen, jump: { key: "t-99", seq: 2 } }, resumed).top, initial.top);
});

const streamFixture = `
 import {createReader} from './src/view/reader.tsx';
 import {createOptions} from './src/options/index.ts';
 document.querySelector('main').dataset.virtualChat='';
 const nodes=new Map(Array.from({length:100},(_,n)=>[String(n),{key:String(n),kind:'user',visibility:'visible',location:{},data:{content:[{type:'text',text:'line '+n}]}}]));
 let snapshot; const listeners=new Set();
 const chat={getSnapshot:()=>snapshot,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)}};
 window.append=text=>{
  nodes.set('answer',{key:'answer',kind:'assistant-step',visibility:'visible',location:{},data:{status:'running',blocks:[{kind:'text',text}]}});
  snapshot={order:[...nodes.keys()],nodes};for(const notify of listeners)notify();
 };
 append('Hello answer');
 const ctx={uiConversation:{binding:()=>({target:()=>chat})},sessions:{binding:()=>undefined}};
 const Reader=createReader(React,ctx,createOptions(React));
 flushSync(()=>root.render(React.createElement(Reader,{sessionId:'one',zh:false,back:()=>{}})));
`;
test(
	"streaming search respects manual scrolling and restores an unchanged selected prefix",
	browserOptions,
	async (t) => {
		const page = await mount(t, streamFixture);
		const answer = page.locator("[data-kind=assistant] .vc-body");
		await answer.click();
		await answer.evaluate((n) => {
			const selection = getSelection();
			if (!selection || !n.firstChild) throw Error("Expected selectable streaming text");
			selection.setBaseAndExtent(n.firstChild, 5, n.firstChild, 1);
		});
		const search = page.getByRole("searchbox");
		assert.equal(await page.evaluate("String(getSelection())"), "ello");
		await search.click();
		await page.keyboard.insertText("answer");
		await page.locator("mark").waitFor();
		await page.evaluate("list.scrollTop=0");
		await page.waitForFunction("row(0)?.textContent.includes('line 0')");
		await page.evaluate(`append('Hello answer and more')`);
		await page.waitForFunction(`document.querySelector('mark')?.parentElement.textContent.endsWith('more')`);
		assert.equal(await page.evaluate("list.scrollTop"), 0);
		await search.press("Enter");
		await page.waitForFunction("list.scrollTop>1000");
		await search.press("Escape");
		assert.deepEqual(
			await page.evaluate("[String(getSelection()),getSelection().anchorOffset,getSelection().focusOffset]"),
			["ello", 5, 1],
		);
	},
);

test("an undisposed search survives empty or conflicting projections and a history prepend", () => {
	const rows = turn("t", 100);
	const base = layout([rows], new Map());
	const restored = layout([turn("earlier", 30), rows], new Map());
	const screen = { height: 300, follow: true, jump: { key: "t-2", seq: 7 } };
	const selected = locate(base, screen);
	for (const transient of [[], [turn("conflict", 2)], [turn("conflict", 101)]]) {
		const scan = locate(layout(transient, new Map()), { ...screen, jump: null }, selected);
		const next = locate(restored, screen, scan);
		assert.equal(next.center, "t-2");
		assert.equal(next.top, locate(restored, screen).top);
	}
});
test(
	"an active hit stays visible while a streaming answer grows past the viewport",
	browserOptions,
	async (t) => {
		const page = await mount(t, streamFixture);
		await page.getByRole("searchbox").fill("answer");
		await page.locator("mark").waitFor();
		await page.evaluate(`append('Hello answer '+ 'more words '.repeat(4000))`);
		await page.waitForFunction(`document.querySelector('mark')?.parentElement.textContent.length>40000`);
		await page.evaluate(
			"new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))",
		);
		assert.ok(
			await page.locator("mark").evaluate((el) => {
				const root = el.closest("[data-virtual-scroll]")?.getBoundingClientRect();
				const mark = el.getBoundingClientRect();
				return root && mark.top >= root.top && mark.bottom <= root.bottom;
			}),
		);
	},
);
