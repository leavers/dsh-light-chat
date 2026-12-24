# Conversation performance trials

Run from the repository root on Linux. Install the pinned dependencies with `pnpm install --frozen-lockfile` and build the client with `pnpm build`. Set `DSH_INSTALL_DIR` to the absolute path of the installed DSH package containing `lib/bin.js`. Use `CHROMIUM_PATH` for an existing headless Chromium executable, or install the Playwright browser with `pnpm exec playwright-core install chromium`.

```sh
node --test tests/perf/report.test.mjs
node tests/perf/short.mjs
```

The short check opens two fresh profiles in sequence, first the stock client and then the built package in the current directory. To test an unpacked release, set `VIRTUAL_PACKAGE` to its absolute directory. The check always uses Chromium and ignores local profile overrides. It starts with 120 steps, 80 in the current turn, and appends two batches of 20 steps at 105 ms intervals. It fails when the last batch exceeds the baseline by more than 15% or the absolute tolerance, whichever allows the larger difference. Tolerances are 10 ms for timer P95, two steps for rendered lag, and 100 elements for the page DOM.

## Custom load

```sh
export BASE=1000 ACTIVE=0 BATCH=6 COUNT=40 DELAY=105
node tests/perf/run.mjs
VIRTUAL_PACKAGE="$PWD" node tests/perf/run.mjs
```

Set `GTK=1` on each command to use a private session bus and headless Wayland compositor. This requires `dbus-run-session`, Mutter with virtual monitor support, and system Python with PyGObject, GTK 4 and WebKitGTK 6.0 bindings. Set `CHECK=1` for the absolute last-batch targets of P95 ≤ 60 ms, rendered lag ≤ 2 steps and DOM ≤ 5,000 elements. Repeat runs with alternating order on an idle machine before drawing conclusions.

Each trial starts a real local DSH Web host with a temporary home. The fixture appends synthetic events directly to its test session without invoking a model or executing commands. Completed turns contain up to 40 steps. `ACTIVE` steps out of `BASE` belong to the current turn. A single warm-up step precedes the first batch. Each step produces two simulated tool results of `LINES` lines, 100 by default, about 5 KB each. For an optional local configuration, `VIRTUAL_PROFILE` can point to a trusted absolute `.mjs` file exporting `async prepare(home)` to populate the disposable home and return additional YAML patch entries. This module executes in the runner process.

## Endurance

```sh
BASE=1000 SOAK_SECONDS=7200 COUNT=10 DELAY=6000 VIRTUAL_PACKAGE="$PWD" node tests/perf/run.mjs
```

`SOAK_SECONDS` replaces the batch count with a wall-clock budget after page readiness. The last batch can be shorter. Each batch enters an unsent draft, reads it back, scrolls up and returns to the tail, checks focus and clears the draft. Every fifth batch scrolls to the top of the loaded transcript. The run stays on one page throughout. Use a short duration first, such as `SOAK_SECONDS=15 COUNT=3 DELAY=200`.

## Reading the JSON lines

- `initial` precedes each batch. The driver requests `live` 700 ms after observing batch completion. A busy renderer can delay the response.
- `ticks`, `p95`, `max` and `long` describe observed intervals of a 20 ms timer in milliseconds, with `long` counting intervals of at least 100 ms. Inspect the sample count when comparing P95 values.
- `expected` is the fixture's cumulative step count. `lag` uses the latest rendered tool description. `statusLag` independently uses the session status bar when available. `nodes` counts all page elements, including hidden elements. `mounted` counts marked step rows in the virtual view.
- Chromium reports `heapBytes` and the CDP JavaScript event listener count `listeners`. These include the entire page and fluctuate with garbage collection. WebKitGTK returns `null` for both. Neither metric measures individual session subscriptions.
- `pinned` and `subs` are protected item and subscription counts reported by the virtual view. Both are `null` for clients without these diagnostics.
- `inputMs` includes the driver round trip until the draft can be read back. `scrolledPx` records the actual upward displacement, which may be zero for short content. `top` marks a scroll to the start of the transcript.
