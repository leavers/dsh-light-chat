# dsh-light-chat

Read long [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) conversations in a separate **Light Chat** tab. The reader mounts a window of turns and a window of rows inside each turn, so a single turn with hundreds of tool calls can stay small on screen. DSH keeps its own composer, submission controls, approvals and questions.

This build supports **DSH Web 0.3.0-rc.4, 0.3.0-rc.5 and 0.4.0-alpha.1**. DSH gates the plugin with `engines.dsh`, and the client checks the runtime capabilities it relies on before registering its view.

## Try it

Use Node.js 26 and pnpm 12.3.4 to build the plugin.

```sh
git clone https://github.com/leavers/dsh-light-chat.git
cd dsh-light-chat
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pwd
```

In DSH Web, open **Plugins → Add plugin**, enter the absolute directory printed by `pwd`, enable the plugin and reload the page. Keep that directory in place while installed. Open a session and select **Light Chat**. Use **Back to Chat** for the original view or to interact with a specialized card. To uninstall, return to Chat and remove the plugin in DSH.

## Read and search

- Scroll up to keep your place. **Latest** returns to the end of the conversation.
- Use **Find** to search loaded message text, including collapsed tools and rows outside the viewport. Use Enter and Shift+Enter to move through hits. Escape clears the query. Load earlier history in the toolbar to extend the search. Browser Find and drag selection can reach only mounted text.
- **Copy** copies the complete text of one entry, even with previews enabled. Tool entries include the tool name, available arguments and result text. Images are separate attachments.
- The reader uses the visible Chat projection. Custom cards can have a simpler text representation. Use Chat for interactive controls, unsupported content or the original formatting.

## Display settings

Set the extra turns and rows to preload, follow new messages, skip offscreen painting, or defer images until they approach the viewport. The default update interval is 33 ms, increasing to 250 ms in hidden tabs. Set both delays to zero for immediate updates. These controls affect this reader only.

Long-text previews, folding older turns, timer diagnostics, adaptive preloading and automatic return on a render error are opt-in. The diagnostic shows extra delay over a 20 ms timer. Adaptive mode temporarily reduces preloading during sustained delays. It cannot prevent a busy host or browser from blocking the page.

Presets can be combined. **Turn off extras** keeps the virtual list. **Reset defaults** restores all display settings. The reader saves preferences in browser storage when available. Search text and timer samples stay in memory. It has no model provider, tools or telemetry.

## Development

`pnpm health` uses `uvx` to run a pinned version of [code-health](https://github.com/leavers/code-health). Browser tests need a Chromium executable and an isolated DSH installation. The following commands use a temporary runtime directory on Linux.

```sh
pnpm check
pnpm health
pnpm build
runtime=$(mktemp -d)
npm install --prefix "$runtime" --no-audit --no-fund @deepseek-ai/dsh@0.4.0-alpha.1 react@19 react-dom@19
export DSH_INSTALL_DIR="$runtime/node_modules/@deepseek-ai/dsh"
export LIGHT_CHAT_REACT_MODULES="$runtime/node_modules"
export CHROMIUM_PATH="$(command -v chromium || command -v google-chrome)"
pnpm pack --pack-destination "$runtime"
tar -xzf "$runtime"/dsh-light-chat-*.tgz -C "$runtime"
export VIRTUAL_PACKAGE="$runtime/package"
pnpm test
pnpm test:reader
pnpm test:loop
pnpm run perf:short
```

Remove the temporary runtime directory after testing. `pnpm format` applies Biome fixes. The CI job runs on pull requests and pushes to `main`.

The browser suites create temporary sessions with synthetic events. The agent suite compares requests, tool results and side effects against Chat using a scripted model. The short performance check compares timer intervals, rendered step lag and page element count against Chat on the same runner.

For a longer diagnostic, run each command with `VIRTUAL_PACKAGE` unset for Chat and set to the unpacked plugin for Light Chat. Each batch reports JSON, including the measured interval of a 20 ms timer and the rendered step count 700 ms after the batch. `CHECK=1` enforces the final batch targets of 60 ms P95, two steps of lag and 5,000 elements. These are targets for a controlled run, not guaranteed latencies.

```sh
BASE=1000 ACTIVE=0 BATCH=6 COUNT=40 DELAY=105 pnpm bench
BASE=1000 SOAK_SECONDS=7200 pnpm bench
```

## License

[MIT](LICENSE)
