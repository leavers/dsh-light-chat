/** Limit all rules to this view and inherit the selected DSH palette. */
export const style = `
[data-virtual-options] {
  --edge: var(--dsw-alias-border-l3, color-mix(in srgb, currentColor 18%, transparent));
  position: absolute; inset: 100% 0 auto auto; z-index: 10;
  box-sizing: border-box; margin: 0; padding: 0 12px 10px;
  width: min(340px, 100%, calc(100vw - 16px)); max-height: min(65dvh, 540px);
  overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
  color: inherit; background: var(--dsw-alias-bg-base, Canvas);
  font: inherit; font-size: 13px; line-height: 1.4; white-space: normal;
  text-align: start; border: 1px solid var(--edge); border-radius: 12px;
  box-shadow: 0 6px 22px color-mix(in srgb, currentColor 12%, transparent);
  scroll-padding-top: 52px;
}
[data-virtual-options] header, [data-virtual-options] label, [data-virtual-options] .presets {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
}
[data-virtual-options] header {
  position: sticky; top: 0; background: inherit; padding: 8px 0; z-index: 1;
}
[data-virtual-options] .presets { flex-wrap: wrap; justify-content: flex-start; }
[data-virtual-options] label { min-height: 34px; padding-block: 2px; border-top: 1px solid var(--edge); }
[data-virtual-options] span { min-width: 0; overflow-wrap: anywhere; }
[data-virtual-options] p, [data-virtual-options] small { display: block; font-size: 12px; opacity: .8; }
[data-virtual-options] p { margin: 8px 0; }
[data-virtual-options] input, [data-virtual-options] button {
  color: inherit; font: inherit; accent-color: var(--dsw-alias-brand-primary, auto);
}
[data-virtual-options] input[type=number], [data-virtual-options] button {
  box-sizing: border-box; padding: 4px 7px; border: 1px solid var(--edge); border-radius: 6px;
  background: transparent; min-height: 28px;
}
[data-virtual-options] input[type=number] { width: min(80px, 38%); text-align: right; }
[data-virtual-options] input[type=checkbox] { width: 16px; height: 16px; cursor: pointer; }
[data-virtual-options] input:disabled { opacity: .55; }
[data-virtual-options] button { cursor: pointer; }
[data-virtual-options] button:hover { background: var(--edge); }
[data-virtual-options] :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, currentColor); }
`;
