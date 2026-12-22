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
	/** Derive keys from byte-independent source offsets within each token list. */
	function parts(tokens: Token[], depth = 0): ReactNode[] {
		let offset = 0;
		return tokens.map((t) => {
			const key = offset;
			offset += t.raw.length;
			if (depth > 32) return t.raw;
			if (t.type === "code")
				return (
					<pre key={key}>
						<code>{t.text}</code>
					</pre>
				);
			if (t.type === "br") return <br key={key} />;
			if (t.type === "hr") return <hr key={key} />;
			if (t.type === "list")
				return React.createElement(t.ordered ? "ol" : "ul", { key }, parts(t.items, depth + 1));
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
		if (!streaming && text.length < 100000) {
			try {
				return <div className="vc-md">{parts(lexer(text))}</div>;
			} catch {
				/* Always retain the complete source when parsing fails. */
			}
		}
		return <div className="vc-body">{text}</div>;
	});
}
