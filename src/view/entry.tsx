import type { ImageRef, Row } from "../data/project.ts";
import type { Settings } from "../options/index.ts";
import { excerpt, type Hit } from "./index.ts";
import { createMarkdown } from "./markdown.tsx";

/** Inputs for one mounted item. */

type Props = {
	row: Row;
	older: boolean;
	retained: boolean;
	deferredHeight?: number;
	zh: boolean;
	settings: Settings;
	hit?: Hit;
	back: () => void;
	image: (ref: ImageRef) => Promise<string>;
};
/** Stable fallback labels for projections without their own captions. */
const names = {
	assistant: ["Assistant", "助手"],
	user: ["You", "你"],
	thinking: ["Thinking", "思考"],
	tool: ["Tool", "工具"],
	error: ["Error", "错误"],
	notice: ["Notice", "通知"],
	other: ["Details", "详情"],
};
/** Resolve only session-owned attachments on mounted rows. */
function createImage(React: typeof import("react")) {
	return function Picture({ item, image, lazy }: { item: ImageRef; image: Props["image"]; lazy: boolean }) {
		const [src, set] = React.useState<string>();
		const ref = React.useRef<HTMLImageElement>(null);
		React.useEffect(() => {
			let active = true;
			const load = () =>
				void image(item).then(
					(url) => {
						if (active) set(url);
					},
					() => {},
				);
			const observer =
				lazy && typeof IntersectionObserver !== "undefined"
					? new IntersectionObserver((entries) => {
							if (entries.some((x) => x.isIntersecting)) {
								observer?.disconnect();
								load();
							}
						})
					: null;
			if (observer && ref.current) observer.observe(ref.current);
			else load();
			return () => {
				active = false;
				observer?.disconnect();
			};
		}, [image, item, lazy]);
		return (
			<img ref={ref} src={src} alt={item.name ?? item.mediaType} width={item.width} height={item.height} />
		);
	};
}
/** Render text separately from the disclosure and copy controls. */
function createBody(React: typeof import("react")) {
	const Markdown = createMarkdown(React);
	/** Expose the precise target to the window layout after expansion. */
	return function Body({
		row,
		hit,
		streaming,
		text,
		visible,
	}: Pick<Props, "row" | "hit"> & { streaming: boolean; text: string; visible: string }) {
		return (
			<>
				{!hit && row.kind === "assistant" ? (
					<Markdown text={visible} streaming={streaming} />
				) : (
					<div className="vc-body">
						{hit ? (
							<>
								{text.slice(0, hit.offset)}
								<mark data-virtual-hit="">{text.slice(hit.offset, hit.offset + hit.length)}</mark>
								{text.slice(hit.offset + hit.length)}
							</>
						) : (
							visible
						)}
					</div>
				)}
			</>
		);
	};
}
/** A publication may arrive before the list has received this frame's focus or selection event. */
function afterInteraction(node: HTMLElement, apply: () => void) {
	const doc = node.ownerDocument;
	/** Recheck both interactions before replacing any of this article's descendants. */
	function busy() {
		const selection = doc.getSelection();
		return (
			node.contains(doc.activeElement) ||
			(selection && !selection.isCollapsed && selection.containsNode(node, true))
		);
	}
	if (!busy()) return apply();
	const resume = () => {
		if (!busy()) apply();
	};
	doc.addEventListener("selectionchange", resume);
	node.addEventListener("focusout", resume);
	return () => {
		doc.removeEventListener("selectionchange", resume);
		node.removeEventListener("focusout", resume);
	};
}

/** Defer automatic folds and Markdown replacements without opening an already folded row on focus. */
function usePresentation(React: typeof import("react"), { row, older, retained, settings }: Props) {
	const article = React.useRef<HTMLElement>(null);
	const idle = settings.idleFold && older && row.kind !== "error" && row.kind !== "user";
	const next = row.running ? "stream" : idle ? "idle" : "normal";
	const [mode, setMode] = React.useState(next);
	React.useLayoutEffect(() => {
		if (mode === next) return;
		if (article.current && (mode === "stream" || next === "idle")) {
			if (retained) return;
			return afterInteraction(article.current, () => setMode(next));
		}
		setMode(next);
	}, [mode, next, retained]);
	return { article, mode };
}

/** Keep copy and disclosure controls available before a preloaded body is built. */
function createHeader(React: typeof import("react")) {
	return function Header({
		row,
		zh,
		back,
		shown,
		toggle,
	}: Pick<Props, "row" | "zh" | "back"> & { shown: boolean; toggle?: (open: boolean) => void }) {
		const [copied, setCopy] = React.useState("");
		const title = row.title || names[row.kind][zh ? 1 : 0];
		/** Copy the original body, including any hidden suffix. */
		async function copy() {
			try {
				await navigator.clipboard.writeText(row.text);
				setCopy(zh ? "已复制" : "Copied");
			} catch {
				setCopy(zh ? "复制失败" : "Copy failed");
			}
		}
		return (
			<div className="vc-head">
				{row.step > 0 && <span>{row.step}</span>}
				{toggle ? (
					<button className="vc-btn" type="button" aria-expanded={shown} onClick={() => toggle(!shown)}>
						{shown ? "▾" : "▸"} {title}
					</button>
				) : (
					<span>{title}</span>
				)}
				{row.running && <span>{zh ? "进行中" : "Running"}</span>}
				{row.kind === "other" && (
					<button type="button" className="vc-btn" onClick={back}>
						{zh ? "查看原版" : "Open Chat"}
					</button>
				)}
				<button className="vc-btn vc-push" type="button" onClick={copy}>
					{copied || (zh ? "复制" : "Copy")}
				</button>
			</div>
		);
	};
}

/** Keep collapsed tools cheap. Only a search hit or explicit expansion reads the entire result. */
export function createEntry(React: typeof import("react")) {
	const Picture = createImage(React);
	const Header = createHeader(React);
	const Body = createBody(React);
	return React.memo(function Entry(props: Props) {
		const { row, zh, settings, hit, back, image, retained, deferredHeight } = props;
		const { article, mode } = usePresentation(React, props);
		const fold = mode === "idle" || ["tool", "thinking", "other"].includes(row.kind);
		const [open, toggle] = React.useState(false);
		const [full, expand] = React.useState(false);
		const shown = !!hit || !fold || open;
		// Materialize once per mount. Keep the measured body in place when scrolling back out.
		const defer = settings.offscreen && deferredHeight !== undefined && !retained && !hit && !open;
		const [ready, setReady] = React.useState(!defer);
		if (!ready && !defer) setReady(true);
		const text = shown && ready ? row.text : "";
		const visible = hit || full ? text : excerpt(text, settings.preview);
		return (
			<article
				ref={article}
				data-kind={row.kind}
				className="vc-row"
				style={
					!ready && shown
						? { height: deferredHeight }
						: settings.offscreen && !hit && !retained
							? { contentVisibility: "auto", containIntrinsicSize: "auto 40px" }
							: undefined
				}
			>
				<Header {...{ row, zh, back, shown }} toggle={fold ? toggle : undefined} />
				{shown && ready && (
					<>
						<Body row={row} hit={hit} visible={visible} text={text} streaming={mode === "stream"} />
						{visible.length < text.length && (
							<button type="button" className="vc-btn" onClick={() => expand(true)}>
								{zh ? "展开全文" : "Show all"} · {text.length}
							</button>
						)}
						{row.images?.map((item) => (
							<Picture key={item.attachmentId} item={item} lazy={settings.media} image={image} />
						))}
					</>
				)}
			</article>
		);
	});
}
