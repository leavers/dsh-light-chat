/** Scope the scroll surface, controls and wrapping to this view only. */
export const style = `
[data-virtual-chat]{display:flex;flex-direction:column;flex:1;height:0;min-height:0;contain:strict;min-width:0;margin-inline-end:var(--dsh-chat-end-inset,0px);position:relative;font-size:14px;--vc-line:color-mix(in srgb,currentColor 13%,transparent);--vc-hover:color-mix(in srgb,currentColor 6%,transparent)}
/* Keep interactive content inside the same resizable column as the host composer. */
[data-virtual-chat] :is(.vc-bar,[data-virtual-scroll]){box-sizing:border-box;width:100%;max-width:var(--dsh-composer-card-max-width,912px);margin-inline:auto}
[data-virtual-chat] .vc-bar{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:6px 12px;border-bottom:1px solid var(--vc-line);font-size:12px}
[data-virtual-chat] :is(.vc-bar,.vc-row) button.vc-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:5px 8px;min-height:28px;border-radius:7px;cursor:pointer;background:transparent;font:inherit;color:inherit;border:none;overflow-wrap:anywhere;text-align:start}
[data-virtual-chat] button.vc-btn:is(:hover,:focus-visible,[aria-expanded=true]){background:var(--vc-hover)}
[data-virtual-chat] .vc-bar > input{min-width:70px;flex:1;max-width:360px;border:1px solid var(--vc-line);border-radius:7px;color:inherit;background:transparent;padding:6px 9px}
[data-virtual-chat] .vc-row{box-sizing:border-box;margin:auto;padding:6px 20px;overflow-wrap:anywhere;line-height:1.6;user-select:text}
[data-virtual-chat] .vc-head{display:flex;gap:5px;align-items:center;font-size:12px;opacity:.83;min-width:0}
[data-virtual-chat] .vc-row[data-kind=user] .vc-body{margin-left:auto;width:fit-content;max-width:90%;background:var(--vc-hover);padding:9px 14px;border-radius:14px}
[data-virtual-chat] .vc-body{white-space:pre-wrap;overflow-wrap:anywhere;min-width:0}
[data-virtual-chat] .vc-row[data-kind=tool] .vc-body{padding:12px;border-left:2px solid var(--vc-line);font:12px/1.6 monospace}
[data-virtual-chat] .vc-row[data-kind=error] .vc-head{color:#cc664d}
[data-virtual-chat] .vc-faint{font-size:12px;opacity:.72}
[data-virtual-chat] .vc-push{margin-inline-start:auto;flex-shrink:0}
[data-virtual-chat] [data-virtual-scroll]{overscroll-behavior:contain;scrollbar-gutter:stable;overflow-x:hidden}
[data-virtual-chat] .vc-row img{max-width:100%;max-height:55vh;object-fit:contain}
[data-virtual-chat] mark{background:#ffce55;color:#191c23}
[data-virtual-chat] .vc-md :is(p,ul,ol,pre,blockquote){margin:.45em 0}
[data-virtual-chat] .vc-md :is(ul,ol){padding-inline-start:1.5em;list-style:revert}
[data-virtual-chat] .vc-md pre{overflow:auto;padding:12px;background:var(--vc-hover);border-radius:8px}
[data-virtual-chat] .vc-md :not(pre)>code{background:var(--vc-hover);padding:.1em .25em;border-radius:4px}
[data-virtual-chat] .vc-md a{text-decoration:underline;color:var(--dsw-alias-brand-primary,inherit)}
@media(max-width:600px){[data-virtual-chat] .vc-row{padding:5px 10px}[data-virtual-chat] .vc-bar{padding:4px;gap:1px}}
`;
