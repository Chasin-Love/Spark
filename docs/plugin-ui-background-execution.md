# MCP page retention and background execution

## Problem and boundaries

Previously all MCP pages refused to be recycled and kept background frames alive, so ordinary plugins also held memory and CPU for a long time.
Now background execution is retained only when a resource explicitly declares it; undeclared pages return to the original recycling policy. Declared pages are also bound by the window budget and idle deadline.
A finished protocol handshake or a stopped session does not mean the editor's internal work is done; real business activity must be distinguished from empty polling.

## Lifecycle

### Connection barrier for first open and session restore

The plugin panel can be cold-opened at the same time as the history projection; an established subscription does not mean the session runtime is ready.
`mcp/uiOpenInstance` first waits for that session's `SessionLifecycleController.ensureReady()`:
when not loaded it restores the existing session, when restoring it shares the same in-flight result, and concurrent opens must not restore twice.
On initialization failure, a nonexistent session or resource release failure the original error propagates, and no page credential is issued.

Session restore completing does not mean the target MCP is connected. It must then wait for that server's existing
connection task to finish, then read the connection identity and issue the page credential. The wait is held by the MCP adapter / pool, and does not wait for
other servers, does not reconnect, and adds no polling, delay or automatic retry count in the UI.

```text
打开 App → session owner.ensureReady → 等待目标 MCP 现有 connecting
                            ├─ connected → 校验 session / lease / 连接身份 → 创建页面
                            └─ failed / owner 已释放或替换 → 拒绝创建
```

The synchronous identity check for an existing page neither waits nor reconnects. A connection failure still shows the error and keeps the reload entry.
If the session is closed or replaced, the lease released or the connection changed during the wait, the old request must not issue a credential to the new owner.
The unsupported fallback of Web / mobile / remote and the continuous / replayable boundaries are unchanged.

Regression `PLM-UI-SESSION-READY`: after a persisted session is released, the real Electron panel and the history subscription reopen at the same time;
a response gate on the reversed runtime preferences request pauses the restore, asserting the page stays preparing with no guest;
after release it is running without a reload, with only one restore, one resource read and one instance. The CLI regression also covers
concurrent opens sharing the restore result, restore failure creating no instance, and an existing invalid credential still being rejected immediately.

This scenario was promoted after manual confirmation on 2026-10-30. The formal entry is
`packages/desktop/test/e2e/plugins/runtime/plugin-ui-session-ready.test.ts`, reusing the same set of assertions of the controlled Electron
fixture, run separately via `--session-ready-only`; both the default plugin glob and the existing desktop CI
can collect it. The Provider uses this case's synthetic responses and an isolated data directory, and does not access real accounts or upstream.
The formal entry reuses the Agent already built by WDIO to avoid duplicate builds exhausting the case budget; the standalone script still builds from source by default.
The exit code and `session-ready-results.json` must together prove the scenario ran successfully; build-only, zero-collection
or passes of other modes must not be taken as success. Only after the Linux Docker single case passes can it join the `plugins-verified` preset.

Regression `PLM-UI-CONNECTION-READY`: the real Electron page stays preparing while MCP initialize is blocked by a control gate;
after release it runs without clicking reload and creates only one instance. The adapter / pool / protocol
unit tests cover failure, concurrent waiting and owner invalidation. The entry keeps using `--managed-only`.

## Page declaration and recycling (2026-10-22)

Only MCP UI pages use this policy; ordinary Browser and Gen UI are unchanged. A page resource requests background retention through
`_meta.ui.backgroundRetention: true` on the `resources/read` HTML content item;
undeclared, false or illegal values do not request it. The resource metadata read rules are kept, and tool metadata cannot grant retention.
The declaration returns to the renderer with the Host registration and the Main handle, and does not depend on the plugin name or the session execution state.

```text
成功 UI 结果 / 手动打开 → 唯一 page owner → 读取页面资源声明 → 创建 guest
                                                ├─ 未声明：隐藏并节流 → 离屏 5 分钟且不忙 → 回收
                                                └─ 声明 true：后台可执行 → 超过 4 个且闲置 30 分钟 → 回收
任务删除 / 重载 / runtime 失效 / 窗口关闭 ───────────────────────────────→ 强制释放
```

- Undeclared pages return to the continuous five-minute offscreen and existing capacity recycling; the hidden container uses `display:none` and does not request
  capturer activity. Before the capability handshake a non-interactive non-zero host surface is provided temporarily so Electron mounts the guest the first time;
  after the handshake it is laid out immediately by the visible anchor / hidden policy, and rAF-dependent internal work is not guaranteed to keep running offscreen.
- A declared page uses a non-zero-size inert background surface and the target guest capturer during retention; only that page is sustained,
  and the whole-window `backgroundThrottling:false` is not set. A hidden/minimized window also counts as background.
- Per window only created, retention-declared and currently invisible MCP pages are counted. When over 4, by least-recently-active first,
  pages inactive for at least 30 minutes and not busy are recycled until 4 remain or there is no qualified candidate. 4 is a soft threshold;
  recently active, visible or working pages are not forcibly closed by this threshold. The 30-task / 64-live-page admission cap is kept.
  Capacity pressure cannot skip a declared page's 30-minute protection; with no qualified candidate, new creation is refused.
- `PluginUiBackgroundRetention` is the sole owner of MCP retention time and timers; window-level capacity still belongs to
  `PluginUiPageManager`. Gen UI does not join the retention queue and its five-minute/capacity behavior does not change.
- No recycling while visible; leaving the visible state refreshes the activity time. New model tool calls/results, App-provided tool
  execution and sampling refresh the activity time; repeated projection of the same result does not. The page's own resources/read,
  tools/call (possibly long polling), heartbeats, paint and size notifications do not refresh the activity time; in-flight calls are still protected by the original busy
  and the Agent's atomic `onlyIfIdle` ruling. User interaction inside the page is covered by visible-period protection.
  When long polling actually delivers a business task, the result may declare `_meta["forge/activity"]: true`; the host renews before clearing the call busy.
  Empty polling does not declare it. A single Craft business operation already has a 120-second cap, and renewal at delivery covers its execution period,
  avoiding the gap where polling just ended and the page has not started computing being treated as expired idle.
- Re-evaluate when a deadline arrives, visibility/business activity/busy state changes, or pages are added or removed. One earliest-expiry timer is used,
  not fixed polling. Recycle serially, re-reading the current count and candidates after each async completion; a deleted instance must not revive.
- Recycling keeps using `tryRecycle → dispose → guest / feed / lease release`, not freezing memory. The widgetState the host has received
  is kept; on reopen a new guest is created and re-handshaken; uncommitted in-memory edit state is lost.
  Task deletion / task capacity eviction still clears the whole task owner and widgetState by the original rules.
  When the Agent refuses recycling the original page is kept; if reopened while awaiting the ruling, the same owner rebuilds it after the release completes.
  The restore intent reads the existing display anchor and does not depend on the old guest's visible state.
  On window restore the recycled current page is likewise rebuilt by the anchor.
- A successful result can still be created with no card mounted; the same logical key shares the admission Promise, and background results do not steal display focus.
  A recycled page can be rebuilt on a new actual tool result, a repeated result does not rebuild. History hydration does not create in batch.
- Web / mobile / remote still do not create a local sandbox; the declaration does not change the continuous / replayable boundaries.

## Regression contract

Verify with real Electron, the production page owner, the Agent and a controlled MCP page that explicitly declares retention:

| Scenario                 | Must assert                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------- |
| Switch away from the session before the tool result arrives | No tool card and no conversation subscription, created by a real Agent result; background work completes, returning reuses the guest |
| No anchor / hidden tab cold start | After the handshake completes while the session is idle, multi-frame initialization runs and the page size is non-zero                                      |
| Session idle / stopped turn | The page's internal rAF work still completes, with no new model turn or host tool call needed                               |
| Window minimized         | Background operation completes; guest identity and edit state unchanged after display is restored                                     |
| Offscreen deadline / capacity pressure | Declared pages are protected by the 4/30 rules, undeclared pages recycled at five minutes                                            |
| Native isolation         | A bypass guest that did not request activity is not woken; a wrong owner / old initId is rejected                             |
| Hide and restore         | The background surface receives no mouse, inline scrolling does not drift, and display is normal after restore                                  |
| Deletion / runtime invalidation | Activity, guest and lease released, late events do not revive                                                |
| Web / remote             | No local sandbox created, no extra subscriptions                                                        |

Entry: `node packages/desktop/scripts/mcp-apps-host-e2e.mjs --background-only`;
existing lifecycle and fallback use `--managed-only`. Real plugin verification directly uses PhotoCraft, which declares background retention:
`SPARK_PHOTOCRAFT_SERVER=/path/to/photocraft/dist/server.mjs node packages/desktop/scripts/mcp-apps-host-e2e.mjs --photocraft-background-only`。
Verified on macOS Electron: the host minimized first then created the plugin the first time, background initialization and editing, retention across the offscreen deadline, and the restore screenshot `photocraft-restored.png`.
The test shell's white background is not evidence of plugin success; it must be combined with the actual command results and the restore screenshot; this fixture does not cover the store install path.

Regression `PLM-UI-RETENTION`: default/false/illegal declarations, five-minute destruction and widgetState rebuild; a declared page
below or at 4 is still retained after timeout, the 30-minute boundary after the 5th joins, oldest first, busy protection, activity extension,
polling not renewing, deletion / re-visibility during async recycling. Pure clock tests cover the policy, and the real `--managed-only`
Electron verifies declaration passing, default destruction, reopening and five-page overflow recycling. Ordinary Browser / Gen UI unchanged.
