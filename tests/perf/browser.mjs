import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { environment, launch } from "./host.mjs";

export async function chrome(trial, url) {
	const opening = chromium.launch({
		executablePath: process.env.CHROMIUM_PATH || undefined,
		headless: true,
		env: environment(trial.home),
		handleSIGINT: false,
		handleSIGTERM: false,
	});
	trial.cleanups.push(() =>
		opening.then(
			(browser) => browser.close(),
			() => {},
		),
	);
	const browser = await opening;
	trial.controller.signal.throwIfAborted();
	const page = await browser.newPage({ viewport: { width: 1250, height: 780 } });
	const { origin } = new URL(url);
	await page.route("**/*", (route) =>
		new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
	);
	page.on("pageerror", (error) => trial.controller.abort(error));
	await page.goto(url);
	const cdp = await page.context().newCDPSession(page);
	return {
		version: browser.version(),
		eval: (js) => page.evaluate(js),
		screenshot: () => page.screenshot(),
		resize: (width) => page.setViewportSize({ width, height: 780 }),
		async clearDraft() {
			await page.keyboard.press("Control+a");
			await page.keyboard.press("Backspace");
		},
		async resources() {
			await cdp.send("HeapProfiler.collectGarbage");
			const { usedSize: heapBytes } = await cdp.send("Runtime.getHeapUsage");
			const { jsEventListeners: listeners } = await cdp.send("Memory.getDOMCounters");
			return { heapBytes, listeners };
		},
	};
}

export async function gtk(trial, url) {
	const { home } = trial;
	const rt = join(home, "rt");
	mkdirSync(rt, { mode: 0o700 });
	writeFileSync(join(home, "url"), url, { mode: 0o600 });
	const server = createServer();
	server.listen(join(home, "driver.sock"));
	trial.cleanups.push(() => server.close());
	await once(server, "listening");
	trial.controller.signal.throwIfAborted();
	const child = launch(
		trial,
		"dbus-run-session",
		[
			"--",
			"mutter",
			"--wayland",
			"--headless",
			"--no-x11",
			"--virtual-monitor",
			"1400x900",
			"--wayland-display",
			"perf",
			"--",
			"/usr/bin/python3",
			fileURLToPath(new URL("./gtk.py", import.meta.url)),
		],
		{
			...environment(home),
			XDG_RUNTIME_DIR: rt,
			GDK_BACKEND: "wayland",
			GIO_USE_VFS: "local",
			GTK_A11Y: "none",
			LIBGL_ALWAYS_SOFTWARE: "1",
		},
	);
	child.stderr.on("data", (chunk) => {
		trial.log = (trial.log + chunk).slice(-8192);
	});
	const [connection] = await once(server, "connection", { signal: trial.controller.signal });
	connection.on("error", (error) => trial.controller.abort(error));
	trial.cleanups.push(() => connection.destroy());
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	async function read() {
		for (;;) {
			const { value, done } = await lines.next();
			if (done) throw Error("WebKitGTK closed unexpectedly");
			if (!value.startsWith("PERF ")) continue;
			const reply = JSON.parse(value.slice(5));
			if (reply.error) throw Error(reply.error);
			return reply.value;
		}
	}
	return {
		version: await read(),
		eval(js) {
			connection.write(`${JSON.stringify(js)}\n`);
			return read();
		},
		clearDraft() {
			return this.eval("(document.execCommand('selectAll'), document.execCommand('delete'))");
		},
		resources: () => ({ heapBytes: null, listeners: null }),
	};
}
