// This function runs unchanged in both engines. Store only the current batch's samples.
export function install(virtual) {
	const all = (selector) => Array.from(document.querySelectorAll(selector));
	const root = () => document.querySelector(virtual ? "[data-virtual-chat]" : "[data-chat-flow]");
	const find = (selector, re) => all(selector).find((el) => re.test(el.innerText.trim()));
	let selected = false;
	let expanded = false;
	let switched = false;
	function ready() {
		find("button", /^(Continue|Close|继续|关闭)$/)?.click();
		const session = find("[role=treeitem]", /Benchmark/);
		if (!selected && session) {
			session.click();
			selected = true;
			return false;
		}
		if (!expanded && !session) {
			const workspace = find("[role=treeitem]", /Example/);
			workspace?.click();
			expanded = !!workspace;
		}
		if (virtual && !switched && !root() && selected) {
			const tab = find("button,[role=tab]", /^(Virtual|轻量)$/);
			tab?.click();
			switched = !!tab;
		}
		const rendered = root()?.innerText;
		if (virtual && rendered?.includes("Cannot display this session"))
			throw Error("Virtual view failed to render");
		return !!rendered?.includes("Check sample");
	}
	let previous = performance.now();
	const samples = [];
	setInterval(() => {
		const now = performance.now();
		samples.push(Math.round(now - previous));
		previous = now;
	}, 20);
	function measure() {
		const count = (selector, key) => {
			const value = Number(document.querySelector(selector)?.dataset[key]);
			return Number.isInteger(value) ? value : null;
		};
		const view = root();
		if (!view || (virtual && document.querySelector("[data-chat-flow]")))
			throw Error("Expected only the selected view");
		const matches = [...view.innerText.matchAll(/Check sample (\d+)/g)];
		const status = [...document.body.innerText.matchAll(/(\d+) steps?\b/g)].at(-1);
		const ticks = samples.splice(0).sort((a, b) => a - b);
		return {
			nodes: all("*").length,
			viewNodes: view.querySelectorAll("*").length,
			mounted: all("[data-virtual-step]").length,
			pinned: count("[data-virtual-pinned]", "virtualPinned"),
			subs: count("[data-virtual-subs]", "virtualSubs"),
			rows: matches.length,
			last: Number(matches.at(-1)?.[1]) || null,
			status: Number(status?.[1]) || null,
			ticks: ticks.length,
			p95: ticks[Math.floor(ticks.length * 0.95)],
			max: ticks.at(-1),
			long: ticks.filter((t) => t >= 100).length,
		};
	}
	window.perfTrial = { ready, measure };
	return true;
}

// Use editing commands to exercise the live composer and its input handlers.
// The draft never leaves the isolated page. No model or tool is invoked.
export function editDraft(action) {
	const input = document.querySelector(
		"[data-composer-input][contenteditable=true], [contenteditable=true][role=textbox]",
	);
	const scroller =
		document.querySelector("[data-virtual-scroll]") ?? document.querySelector("[data-conversation-scroll]");
	if (!input || !scroller) throw Error("Missing composer or scroll container");
	const text = () => input.value ?? input.innerText;
	const draft = "BenchmarkDraft";
	if (action === "entered") return text().includes(draft);
	if (action === "empty") return !text().trim();
	if (action === "type") {
		if (text().trim()) throw Error("Composer still has a draft");
		input.focus({ preventScroll: true });
		getSelection().collapse(input, 0);
		document.execCommand("insertText", false, draft);
		return true;
	}
	if (document.activeElement !== input || !text().includes(draft)) throw Error("Draft or focus lost");
	if (action === "scroll" || action === "top") {
		const before = scroller.scrollTop;
		scroller.scrollTo({ top: action === "top" ? 0 : before - 320, behavior: "instant" });
		if (action === "top" && scroller.scrollTop > 1) throw Error("Could not reach top of transcript");
		return Math.round(before - scroller.scrollTop);
	}
	scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
	return true;
}
