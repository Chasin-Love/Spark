# Web browser support range

The `packages/web` builds (remote control `/remote`, share pages, Web sign-in) run in the user's own browser, whose version we do not control. Desktop Electron ships a new Chromium and is out of scope here.

## Minimum versions

| Layer          | Minimum version                              | Source                                                                       |
| ------------- | --------------------------------------------- | ---------------------------------------------------------------------------- |
| JS syntax      | Chrome/Edge 111, Firefox 114, Safari/iOS 16.4 | Vite 8 default `build.target: "baseline-widely-available"`                   |
| CSS            | Chrome/Edge 111, Safari 16.4                  | `packages/ui/src/styles.css` theme tokens use `color-mix()` directly, no fallback color |
| JS runtime API | Same as above; the APIs below are polyfilled | core-js imports at the top of `packages/web/src/main.tsx`; for pdf.js see below |

The officially supported range is Chrome/Edge 111+. Browsers below 111 are not promised to work: polyfills only keep common pages from crashing on missing APIs, borders and some background colors may be missing, and PDF preview was not verified on those versions.

## Polyfill rules

Vite only transpiles syntax; it does not polyfill runtime APIs. If code or a dependency uses an API above the syntax baseline above, import the specific core-js module (`core-js/stable/<namespace>/<method>`) at the top of `packages/web/src/main.tsx`, never the whole package.

| API                          | First native version (Chrome) | Used by                      |
| ---------------------------- | ---------------------- | ---------------------------------- |
| `Array.prototype.toSorted`   | 110                    | many places in `packages/ui`, `packages/web` |
| `Array.prototype.toReversed` | 110                    | `packages/ui`                      |
| `Object.groupBy`             | 117                    | third-party dependency chunk |

- Polyfill imports must come before every other import in `packages/web/src/main.tsx`. ES modules execute in import order, so the API is ready before other modules evaluate.
- core-js detects native implementations first and does not override native methods on newer browsers.
- Imported only in `packages/web`; `packages/ui` is not responsible for patching the environment, and desktop never loads these modules.
- When adding an API not in the table and above the syntax baseline, update this table and the imports at the top of `main.tsx` in sync. APIs used by pdf.js are not listed here; see the next section.
- `AbortSignal.any` (Chrome 116) gets no polyfill and `packages/web` never calls it directly. To merge caller cancellation with a request deadline, use `AbortController` plus `setTimeout`, with the deadline covering the full body read; remote-control requests reuse `withWebRemoteControlHttpSignal`, and Web sign-in uses the same pattern inside `webRegionalOAuth.ts`. `AbortSignal.timeout` (Chrome 103) is within the baseline and can be used directly.

## PDF preview (pdf.js)

pdf.js runs in two separate global scopes: the page main thread, and the Worker that `packages/ui/src/components/ui/pdf-viewer.tsx` loads separately via `workerSrc`. The `main.tsx` polyfills only patch the main-thread globals and never reach the Worker.

The default `pdfjs-dist` build calls `URL.parse` (Chrome 126) and `Promise.withResolvers` (Chrome 119) directly on both sides. The main thread's `getUrlProp()` calls `URL.parse` before creating the Worker, so string URLs (blob/http/https) throw `TypeError` outright on Chrome/Edge 111-125 and the conversation area crashes. Even with `Promise.withResolvers` polyfilled on the main thread, Uint8Array and range data sources only render by degrading to a main-thread fake worker after the Worker fails to start; polyfilling `URL.parse` on the main thread too would enable the real Worker, and range data sources would then fail on the Worker's missing `Promise.withResolvers`.

So the Web build switches to the official pdf.js legacy build:

- `packages/web/vite.config.ts` uses two exactly-matching aliases to swap the `pdfjs-dist` main entry and `pdfjs-dist/build/pdf.worker.min.mjs` for the same-version files under `pdfjs-dist/legacy/build/`. The legacy build's main-thread and Worker files each carry their own core-js polyfills, covering both global scopes.
- Aliases must match exactly with regexes. A string key `"pdfjs-dist"` matches by prefix and would rewrite the Worker path to a wrong one.
- The main thread and the Worker must come from the same `pdfjs-dist` version, or the Worker's version check rejects the document.
- Switch only in `packages/web`. Desktop Electron uses the default build and `packages/ui` source is unchanged. The dev server and the production build use the same aliases; dev also excludes `pdfjs-dist` via `optimizeDeps.exclude`, or the dependency scan treats the `?url` Worker import as a pre-bundle and fails.
- pdf.js APIs come with the legacy build, so `main.tsx` no longer imports polyfills for pdf.js.
- When upgrading `pdfjs-dist`, retest with the regression scenarios below on older browsers.

## Regression scenarios

- ZCT-2118215639243444224: opening a remote-control conversation in Chrome 109, when a turn contains a Hook execution record, `ConversationHookDetailsAction` calls `executions.toSorted` and throws `TypeError`, and the area error boundary shows “这块界面出了点问题” (something went wrong in this area). With the polyfill the conversation renders normally. E2E: `packages/desktop/test/e2e/conversation-session/hooks/conversation-session-hooks-mobile.test.ts` (HK-MOB-01, pending), defaulting to a new Chrome; setting `SPARK_E2E_MOBILE_BROWSER_EXECUTABLE` selects an older browser.
- Opening a PDF preview sourced from a string URL on Chrome/Edge 111-125 (for example a PDF attachment pasted into the phone input box, whose data source is a blob URL), pdf.js throws `TypeError: URL.parse is not a function`. react-pdf rethrows it synchronously in an effect and the whole conversation area is replaced by the error boundary with “这块界面出了点问题” (something went wrong in this area). With the legacy build, the PDF renders normally using the real Worker. E2E: `packages/desktop/test/e2e/conversation-session/presentation/conversation-session-pdf-preview-mobile.test.ts` (PDF-MOB-01, pending), browser selection same as HK-MOB-01.
- 3.18.0 release acceptance Case 69: in Chrome 113, clicking 「通过浏览器授权登录」 (sign in via browser authorization) immediately reported authorization incomplete. `webRegionalOAuth.ts` called `AbortSignal.any` before the `/api/v1/oauth/cli/init` request, threw `TypeError`, and the authorization popup closed at once. After switching to `AbortController` merging cancellation with a 15-second deadline, init, polling, cancel and timeout work with the original semantics on Chrome 113.
- Regional sign-in in the 3.18.0-3.18.2 App built-in browser failed: when `window.open` returned `null` it immediately showed “授权流程未完成” (authorization flow incomplete); Android WebView opening the popup in the current page destroyed the original page's polling; the original iOS page paused when backgrounded. Regional sign-in switched to same-page navigation with no popup, see [区域登录同页跳转 (regional sign-in same-page navigation)](./web-remote-login.md#区域登录同页跳转). E2E: the `no-popup` scenario in `regional-login.mjs` still completes sign-in with `window.open` forced to return `null`.
- After building, the polyfills for each table entry are present in the output, and the core-js code sits ahead of the business code in the entry chunk; the PDF chunk and `pdf.worker.min-*.mjs` come from `pdfjs-dist/legacy/build/`.
