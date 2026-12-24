import { bounds, type Change, defaults, presets, type Settings } from "./preferences.ts";
import { style } from "./style.ts";

/** The toolbar owns both the trigger and the panel's lifetime. */
type Props = { settings: Settings; change: Change; zh: boolean; close: () => void };

/** Keep labels and keys paired so a new preference cannot ship without a control. */
const labels = {
	overscan: ["Extra turns on each side", "上下各预载轮数"],
	inner: ["Extra rows per side in a turn", "轮内上下各预载行数"],
	follow: ["Follow new messages", "跟随新消息"],
	idleFold: ["Fold older turns when idle", "空闲时折叠旧轮次"],
	preview: ["Preview length (characters)", "预览长度（字符）"],
	offscreen: ["Skip offscreen painting", "跳过屏幕外的绘制"],
	media: ["Load media on demand", "按需加载媒体"],
	batchMs: ["Batch updates (ms)", "合批间隔（毫秒）"],
	hiddenMs: ["Hidden tab delay (ms)", "后台间隔（毫秒）"],
	hud: ["Show local timer lag (P95)", "显示本地计时器延迟（P95）"],
	adaptive: ["Reduce preloading on lag", "卡顿时减少预载"],
	threshold: ["Lag threshold (ms)", "延迟阈值（毫秒）"],
	autoReturn: ["Return to Chat on render error", "渲染出错时返回原版"],
	historyWindow: ["Load a turn-centered history window", "按轮次窗口按需加载历史"],
} satisfies Record<keyof Settings, [string, string]>;

/** Bind each label to one control, including when multiple tabs are open. */
function createField(React: typeof import("react")) {
	/** Keep transient empty input out of the settings store while editing a number. */
	return function Field({ name, settings, change, zh }: Omit<Props, "close"> & { name: keyof Settings }) {
		const id = React.useId();
		const value = settings[name];
		const disabled = name === "threshold" && !settings.adaptive;
		const [draft, setDraft] = React.useState<string>();
		return (
			<label htmlFor={id}>
				<span>
					{labels[name][zh ? 1 : 0]}
					{disabled && (
						<small>{zh ? "请先开启“卡顿时减少预载”" : "Enable preload reduction to adjust"}</small>
					)}
				</span>
				{typeof value === "number" ? (
					<input
						id={id}
						type="number"
						name={name}
						value={draft ?? value}
						disabled={disabled}
						min={bounds[name as keyof typeof bounds][0]}
						max={bounds[name as keyof typeof bounds][1]}
						step={1}
						onChange={({ currentTarget: input }) => {
							setDraft(input.value);
							if (Number.isFinite(input.valueAsNumber)) change({ [name]: input.valueAsNumber });
						}}
						onBlur={() => setDraft(undefined)}
						onKeyDown={(event) => {
							if (event.key === "Enter") event.currentTarget.blur();
						}}
					/>
				) : (
					<input
						id={id}
						type="checkbox"
						name={name}
						checked={value}
						onChange={(event) => change({ [name]: event.currentTarget.checked })}
					/>
				)}
			</label>
		);
	};
}

/** The composer and wrapped toolbars can both change the available height. */
function fitPanel(panel: HTMLDialogElement | null) {
	const view = panel?.closest("[data-light-chat]");
	const toolbar = panel?.parentElement;
	if (!panel || !view || !toolbar) return;
	const fit = () => {
		const available = view.getBoundingClientRect().bottom - panel.getBoundingClientRect().top;
		panel.style.maxHeight = `${Math.min(540, Math.max(0, Math.floor(available)))}px`;
	};
	fit();
	const observer = new ResizeObserver(fit);
	observer.observe(view);
	for (const row of view.querySelectorAll(".vc-bar")) observer.observe(row);
	return () => observer.disconnect();
}

/** Render a non-modal popover inside the toolbar's own stacking context. */
export function createPanel(React: typeof import("react")) {
	const Field = createField(React);
	/** Focus close on open, restoring the trigger when leaving via the keyboard. */
	return function Panel({ settings, change, zh, close }: Props) {
		const panel = React.useRef<HTMLDialogElement>(null);
		React.useLayoutEffect(() => fitPanel(panel.current), []);
		React.useLayoutEffect(() => {
			const origin = document.activeElement;
			const root = panel.current;
			root?.querySelector("button")?.focus({ preventScroll: true });
			return () => {
				if (origin instanceof HTMLElement && root?.contains(document.activeElement))
					origin.focus({ preventScroll: true });
			};
		}, []);
		const title = zh ? "轻量视图设置" : "Light Chat settings";
		return (
			<dialog
				data-virtual-options=""
				ref={panel}
				open
				aria-label={title}
				onKeyDown={(event) => {
					if (event.key === "Escape") {
						event.stopPropagation();
						event.preventDefault();
						close();
					}
				}}
			>
				<style>{style}</style>
				<header>
					<strong>{title}</strong>
					<button type="button" onClick={close}>
						{zh ? "关闭" : "Close"}
					</button>
				</header>
				<div className="presets">
					<button type="button" data-preset="compact" onClick={() => change(presets.compact)}>
						{zh ? "减少预载" : "Load less"}
					</button>
					<button type="button" data-preset="smooth" onClick={() => change(presets.smooth)}>
						{zh ? "加快更新" : "Faster updates"}
					</button>
					<button type="button" data-preset="off" onClick={() => change(presets.off)}>
						{zh ? "关闭附加优化" : "Turn off extras"}
					</button>
					<button type="button" data-preset="reset" onClick={() => change(defaults)}>
						{zh ? "恢复默认" : "Reset defaults"}
					</button>
				</div>
				<p>
					{zh
						? "预设可叠加。预览和更新间隔填 0 可关闭。"
						: "Presets combine. Set preview length or either delay to 0 to turn it off."}
				</p>
				{(Object.keys(labels) as (keyof Settings)[]).map((name) => (
					<Field key={name} name={name} settings={settings} change={change} zh={zh} />
				))}
			</dialog>
		);
	};
}
