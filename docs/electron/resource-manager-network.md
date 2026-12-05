# Resource manager network request observation

## Confirmed scope

- The network page sits after CPU, memory, and storage, showing only time, process/PID, method, and URL; it collects no Headers, request/response bodies, or SSE/WS messages, and shows no completion status or duration.
- It only covers the local Main, window Host, the App's own Renderer, and managed CLIs; plugin management CLIs' own requests are included, while MCP transport/auth, Bash/MCP child processes, external web pages in the built-in browser, remote CLIs, and raw SSH/TCP connections are excluded.
- The App's own plan and rewards pages stay in scope; nothing is excluded wholesale by webview type.
- The resource manager window is the sole start/stop owner: when unopened, no network listener for this feature is installed and no collection timer is created; once open, collection continues across tabs; on close, renderer crash, or destroy, it stops immediately and releases records. Reopening is a new captureId that accepts no old batches. Clearing also rotates the captureId and drops each process's pending batches, rejecting in-flight results from before the clear.
- Only requests created after the listener took effect are recorded; no history or pre-existing SSE/WS connections are backfilled. The UI shows the latest 1,000 entries with the evicted count visible; nothing is persisted. URLs drop username, password, and fragment, and query values are uniformly redacted and length-limited.

## Implementation and invariants

```text
窗口打开 → Main captureId → Chromium observer + Main Node observer
                        → 已存活/后来启动的 Host → Node observer + 本地 CLI 控制通知
CLI Node observer → 有界批次 → Host → Main 唯一列表 → 专用 preload → 网络页
窗口关闭 → 注销 observers + 通知 Host/CLI 停止 → 清缓存 → 拒收旧 captureId
```

Node subscribes to diagnostics_channel without replacing fetch/http, dispatcher, or Agent, and without changing proxy, noProxy, custom CA, retry, or cancel. An HTTP proxy absolute path restores the target URL; CONNECT is the proxy's internal connection and is no longer recorded as a business request. Chromium uses a shared onBeforeRequest dispatcher that coexists with other registered observers (such as the official build's security-check diagnostics); disabling this feature unregisters no other observers.

The CLI's process/networkCapture control notifications are handled immediately: they do not enter the business FIFO, do not wait for database readiness, do not refresh idle, do not start the CLI, and do not trigger the watchdog. Listeners are released when the connection/process closes. Transport and callback exceptions only affect observation; batches are bounded by count and interval, and under stdio congestion diagnostic batches are dropped, never buffering bodies or blocking the business.

Host only joins the local CLI registry this process already has, and a new client inherits the current collection state at registration. Remote services, relay, conversation continuous/replayable, owner/lease, and task snapshots never touch diagnostic data. Main holds only diagnostic data, no task business state.

## Impact

| Level | Entry/owner | Changes and isolation |
| --- | --- | --- |
| must-change | Help/question mark → ResourceManagerApp → dedicated preload | shared singleton window; network display projection, filtering as local UI state; CPU/memory polling explicitly enabled per tab |
| must-change | resourceManagerWindow / desktopHostProcess / Host index | window start/stop, Host lifecycle, bounded batches with captureId |
| must-change | Node diagnostics adapter / local CLI registry / stdio control | no listener by default; new processes join; diagnostics stay out of the business lifecycle |
| must-change | MCP transport fetch | async-context exclusion; original proxy and auth behavior unchanged |
| must-verify | other observers on the shared onBeforeRequest dispatcher / three proxy egress paths | Electron single-listener limit; direct, proxy, noProxy, certificate, and failure paths |
| isolated | Web/phone, remote CLI, external browser | no new entries, no collection-control propagation, no task recovery semantics change |

Code scan entries: ResourceManagerApp, openResourceManager, registerHostProcess, SparkAgentProcessManager, createMcpTransportFetch, SparkProtocolNdjsonConnection; followed direct callers through to Host/CLI without expanding to all statically reachable features. desktop is currently not an architecture-policy managed module, so passing the architecture gate is no substitute for runtime proof.

The feature map gains network aliases, node entries, and window lifecycle invariants. No product scope awaits decision; Body, remote, and raw socket were explicitly pruned by the user, and themes/platforms use representative coverage.

## Acceptance cases and evidence

| ID | Setup/action | Assertion | Evidence |
| --- | --- | --- | --- |
| NET-01 | send requests while unopened/open/after close | the new listener exists only while open; reopening has no old records | Node unit tests + desktop E2E |
| NET-02 | four local process kinds send HTTP, SSE, WS handshakes | one row per request; no bodies; MCP/Bash never appear | collection/Host/CLI unit tests + App run |
| NET-03 | direct, HTTP proxy, CONNECT, noProxy, custom CA | business routes/results unchanged, list shows target URLs, no CONNECT duplicates | local upstream/proxy integration tests |
| NET-04 | toggle the listener while a long CLI business request hangs | control takes effect immediately, business not terminated, watchdog not triggered | protocol transport tests |
| NET-05 | new client/Host, close and reopen, late notifications | new processes inherit state; old captureIds dropped; no implicit spawn | registry/lifecycle tests |
| NET-06 | high-density events, clear, switch tabs | bounded memory; clear works; network page does not poll CPU; light/dark themes and Chinese/English usable | unit tests + desktop E2E |
| NET-07 | toggle network collection while other onBeforeRequest observers are listening | original observers kept, listener failure does not block requests | dispatcher regression (the official build separately runs the security-check diagnostics regression) |

Write the regressions above first, then implement; desktop E2E uses a local HTTP service, depending on no real model or public network. Before release, run root typecheck/lint, CLI typecheck/lint, affected unit tests, and resource manager E2E; cross-OS items not run are listed honestly in the commit notes.

## Implementation verification (2026-09-28)

- macOS arm64, Node 24.14.0, Electron 41.0.3: affected root unit tests passed, 13 files / 95 cases; CLI passed 4 files / 45 cases.
- Real local upstream/proxy verified Host CONNECT, CLI forward proxy, and noProxy: original responses/routes unchanged and CONNECT not double-recorded; MCP direct and proxied both stay out of the list. SSE, native WebSocket, and ws library handshakes record only one metadata entry.
- Desktop E2E passed: real Main/Renderer requests, external session exclusion, cross-tab collection, filtering, clearing, and reopening with no history; dark-English/light-Chinese screenshots manually reviewed. Run record `desktop-e2e-20260928-030204-914`, executed after rebuilding App/CLI from current source.
- `pnpm typecheck`, root `pnpm lint`, CLI `typecheck`, and `architecture:check --changed` passed. The feature map's new seeds parse, with no new dangling edges (the original graph already has 4).
- Standalone CLI `lint` still reports the pre-existing `max-lines`, covering large files like debug, contracts, adapters, and bootstrap that are not exempted per the standalone subproject config; this round's root lint added no errors. An extra check of desktop `tsconfig.main.json` still shows pre-existing rootDir/type errors, with none from this network module.
- No Windows/Linux real-device or enterprise-proxy custom-CA joint testing; the original proxy/CA implementation is reused and the existing policy unit tests pass. Previously established SSE/WS are not backfilled; under stdio backpressure diagnostics may be dropped, and the business protocol is never throttled.
