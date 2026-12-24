import { lexer, type Token } from "marked";
import type { ReactNode } from "react";

/** Only these tags are created. Raw HTML and external images remain text. */
const tags = new Map([
	["paragraph", "p"],
	["blockquote", "blockquote"],
	["strong", "strong"],
	["em", "em"],
	["del", "del"],
	["codespan", "code"],
	["list_item", "li"],
]);
/** Format completed replies using plain React children, never HTML injection. */
export function createMarkdown(React: typeof import("react")) {
	/** Appending to the existing text preserves native selection offsets through the last chunk. */
	function Stream({ text }: { text: string }) {
		const root = React.useRef<HTMLDivElement>(null);
		React.useLayoutEffect(() => {
			const body = root.current;
			if (!body) return;
			const node = body.firstChild;
			if (node instanceof Text && text.startsWith(node.data)) node.appendData(text.slice(node.length));
			else body.textContent = text;
		}, [text]);
		return <div className="vc-body" ref={root} />;
	}
	/** Derive keys from byte-independent source offsets within each token list. */
	function parts(tokens: Token[], depth = 0): ReactNode[] {
		let offset = 0;
		return tokens.map((t) => {
			const key = offset;
			offset += t.raw.length;
			if (depth > 32) return t.raw;
			if (t.type === "escape") return t.text;
			if (t.type === "code")
				return (
					<pre key={key}>
						<code>{t.text}</code>
					</pre>
				);
			if (t.type === "br") return <br key={key} />;
			if (t.type === "hr") return <hr key={key} />;
			if (t.type === "table") return <pre key={key}>{t.raw}</pre>;
			if (t.type === "list") {
				const items = parts(t.items, depth + 1);
				return t.ordered ? (
					<ol key={key} start={Number(t.start)}>
						{items}
					</ol>
				) : (
					<ul key={key}>{items}</ul>
				);
			}
			const tag = t.type === "heading" ? `h${t.depth}` : tags.get(t.type);
			const children = "tokens" in t && t.tokens ? parts(t.tokens, depth + 1) : t.raw;
			if (tag) return React.createElement(tag, { key }, t.type === "codespan" ? t.text : children);
			if (t.type === "link" && /^https?:\/\//i.test(t.href))
				return (
					<a key={key} href={t.href} target="_blank" rel="noopener noreferrer">
						{children}
					</a>
				);
			return t.type === "text" ? children : t.raw;
		});
	}
	return React.memo(function Markdown({ text, streaming }: { text: string; streaming: boolean }) {
		if (streaming) return <Stream text={text} />;
		if (text.length < 100000) {
			try {
				return <div className="vc-md">{parts(lexer(text))}</div>;
			} catch {
				/* Always retain the complete source when parsing fails. */
			}
		}
		return <div className="vc-body">{text}</div>;
	});
}
