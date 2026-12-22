import type { ImageRef, Row } from "../data/project.ts";
import type { Settings } from "../options/index.ts";
import { excerpt, type Hit } from "./index.ts";
import { createMarkdown } from "./markdown.tsx";

/** Inputs for one mounted item. */

type Props = {
	row: Row;
	older: boolean;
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
		text,
		visible,
	}: Pick<Props, "row" | "hit"> & { text: string; visible: string }) {
		return (
			<>
				{!hit && row.kind === "assistant" ? (
					<Markdown text={visible} streaming={row.running} />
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
/** Keep collapsed tools cheap. Only a search hit or explicit expansion reads the entire result. */
export function createEntry(React: typeof import("react")) {
	const Picture = createImage(React);
	const Body = createBody(React);
	return React.memo(function Entry({ row, older, zh, settings, hit, back, image }: Props) {
		const idle = settings.idleFold && older && !row.running && row.kind !== "error" && row.kind !== "user";
		const fold = idle || ["tool", "thinking", "other"].includes(row.kind);
		const [open, toggle] = React.useState<boolean>();
		const [full, expand] = React.useState(false);
		const [copied, setCopy] = React.useState("");
		const shown = !!hit || (open ?? !fold);
		const text = shown ? row.text : "";
		const visible = hit || full ? text : excerpt(text, settings.preview);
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
			<article
				data-kind={row.kind}
				className="vc-row"
				style={
					settings.offscreen && !hit
						? { contentVisibility: "auto", containIntrinsicSize: "auto 40px" }
						: undefined
				}
			>
				<div className="vc-head">
					{row.step > 0 && <span>{row.step}</span>}
					{fold ? (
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
				{shown && (
					<>
						<Body row={row} hit={hit} visible={visible} text={text} />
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
