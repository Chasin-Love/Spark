# Memory leak static audit (2026-09-03)

Background: the user reported steadily growing desktop memory. This is a read-only static audit of the whole repository, split into 6 tracks by process boundary (desktop main/host, services, UI store/hooks, UI components, agent CLI, rpc/server/shared), about 900k lines of source (excluding tests). Every finding was confirmed by reading the surrounding context for the missing cleanup path; bare grep hits are not included; entries marked ✔ were double-checked against the source by the lead auditor.

The audit conclusions only locate risks and contain no code changes. Before fixing, the design tradeoffs must be confirmed at the spec level (see "Design questions needing a decision").

## Process view: where the memory grows

```
 Renderer (per window)            Local Host (per window)          Agent CLI (per workspace)
 ┌──────────────────────┐         ┌──────────────────────┐        ┌──────────────────────────┐
 │ shiki tokensCache    │         │ bots watchTaskStream │        │ InMemorySessionEventStore│
 │ task snapshot cache  │         │ pty / fs.watch hung  │        │   one event/token        │ 
 │ rows.window grows    │         │ per-session mirrored │        │   append O(n) copy       │ 
 │ workspaces kept      │         │ remote handle leaked │        │ child publisher kept     │   
 └──────────────────────┘         └──────────────────────┘        │ backgroundTasks/registry │ 
                                                                  └──────────────────────────┘
 Main (singleton)
 ┌────────────────────────────────────────────┐
 │ will-download on defaultSession, leaks on   │  
 │ window close; streamBatches non-terminal    │ 
 │ runs kept; cron terminal subs / heartbeat   │ 
 └────────────────────────────────────────────┘
```

## 1. High risk (each can independently explain "keeps growing")

### CLI-H1 ✔ Production sessions use the in-memory event store; per-token events stay forever; append copies the whole array

- `apps/spark-cli/packages/adapters/src/storage/index.ts:26-60`: `eventsBySession: Map<SessionId, SessionEvent[]>`, `append` does `set(id, [...events, storedEvent])`, an O(n) copy; only `deleteSession` can delete, and core/bootstrap have no caller.
- `bootstrap/src/forge-protocol/server-operations.ts:3493`, `bootstrap/src/app/create-app.ts:558`: every protocol session record gets a `createInMemorySessionEventStore()`.
- `core/src/runtime/methods/model-streaming-event.ts:11-12` → `events.ts:101`: every `ModelStreaming` delta and `ToolCallProgress` goes into the store; compact (`core/src/compact`, `core/src/context`) does not reference eventStore and does not trim it.
- Growth: one entry per token / per tool progress, only growing for the session's resident lifetime; `[...events, x]` creates O(n²) short-lived garbage and worsens GC; `rebuildProjection()` (`message-persistence.ts:509`) fully reduces the array in several places within a turn.
- Note: the comment at `events.ts:79-82` says the live sink relies on the store-assigned `sequenceNumber` as the only ordering fact, so "transient events do not enter the store" also needs to guarantee seq allocation, which is a design change.

### CLI-H2 Subagent child sessions' V4 publisher is never released

- `bootstrap/src/forge-protocol/server-operations.ts:3225` routes child sessionId events to `v4Gateway.ingestDetachedLiveSession` (`v4-gateway.ts:810-816`), creating for the child id a `ConversationTopicPublisher` (full projection + 2000 log entries), `rawSequenceStates`, `detachedLiveSessions` and a telemetry normalizer.
- All callers of the only release path `cleanupSessionRuntime(sessionId)` (`v4-gateway.ts:1988-2041`) pass the parent id; there is no parent→child mapping.
- Growth: each subagent run leaks a whole publisher set, resident until process exit even after the parent session closes/deactivates. Violates invariant 5 of `docs/session-idle-deactivation.md`.

### UI-H1 ✔ shiki token cache unbounded; streaming Edit preview writes one entry per chunk

- `packages/ui/src/lib/shikiHighlighter.ts:59` `tokensCache`, written at `:173`; no delete/clear/limit in the whole file. The key includes `code.length + first/last 100 characters`.
- Call chain `ToolCallBlocks/renderers/edit.tsx` → `EditInlineDiffContent.tsx:77` → `highlighted-lightweight-diff-preview.tsx:66`; `fileSummaries.ts:234-238` synthesizes a diff on the spot from `input.old_string/new_string`, and while tool input streams in, each chunk generates a new patch with a new key, and every intermediate state gets tokenized and permanently cached. A single entry is up to 120k characters, and `tokens` is a two-dimensional ThemedToken array several times the source text's size.
- Two independent UI audit tracks pointed at the same entry.

### UI-H2 ✔ task snapshot in-memory cache unbounded

- `packages/ui/src/hooks/useForgeTaskService.ts:15-18`: `snapshotCacheByService: WeakMap<service, Map<key, {etag, snapshot}>>`; the outer key is an app-level singleton, effectively permanent; the inner value is a full `ForgeTaskSnapshot` (including messages). Deletion only happens at `:276` when the snapshot is empty. The persistence layer in the same file has triple limits of 20 entries / 2MB / 256KB; the memory layer has none.
- Growth: +1 per opened task, and +1 more when the same task changes messageLimit/model/thoughtLevel.

### MAIN-H1 ✔ `will-download` listener attached to the process-level defaultSession, guaranteed leak on window close

- `packages/desktop/src/main/browserView/browserGuestManager.ts:2931-2932`, `:3651`, `:3661`. The webview sets no partition (no `partition` in the file), so `guest.session` is `defaultSession`. In `detachGuest`, `if (!guestDestroyed) tab.downloadCleanup?.()` is skipped when the guest is already destroyed, and the `finally` then sets `downloadCleanup` to undefined, leaving no chance to clean up.
- `index.ts:2388` `win.on("closed") → closeWindow()` always hits it (the guest is destroyed with the embedder when the window closes). Every closed window leaks N closures (N = number of tabs), each holding tab/owner/manager; more than 10 triggers `MaxListenersExceededWarning`.
- Fix: `setupDownloadTracking` first takes `const guestSession = guest.session`, cleanup uses that reference for `removeListener`, and `detachGuest` calls it unconditionally.

### MAIN-H2 ✔ `TaskRealtimeBus.streamBatches` never deleted for runs that end non-terminally

- `packages/desktop/src/main/taskRealtimeBus.ts:129`; delete only at `:508` and `:532`, both requiring `event.terminal`; `releaseLease` (`:353`) / `releaseLeasesForHost` (`:369`) only `flushBatch` without deleting; `unregisterHost` does not touch it.
- On the host side, `host/index.ts:1297-1310` unconditionally releases the lease in `finally`; interruption/cancellation/`sendPrompt` throwing/remote disconnect all produce no terminal event.
- Growth: every non-terminally ended run leaks one `PendingStreamBatch` (replay limit 60 batches / 512KB); `registerHost` / `updateHostWorkspaceKeys` (`:739`) iterate all residual batches to replay to a new host, snowballing as more windows open.

### SVC-H1 ✔ bots `watchTaskStream` per-task state is only released on in-stream terminal events

- `packages/services/src/bots/botsService.ts:762` `streamSubscriptions`, `:777` `runningTasks`, `:778` `liveStatusProgressByTaskId`, `:772-776` `typingTargets/typingIntervals`; the only release points are `:4827-4877` (`task_complete`/`task_error`) and the whole dispose at `:7416`. `streamSubscriptions.delete` appears only at `:4877` in the whole file.
- Non-releasing paths: `:5643-5661` prompt failure only deletes `runningTasks`; after a remote workspace disconnect or a remote host restart the terminal event never arrives; the UI side deleting the task; CLI crashes; `:4833` `writeContext` throwing skips dispose.
- Leaked objects: the stream subscription plus the whole `handleStreamEvent` closure (the entire round's `assistantParts`, `toolCalls` Map, `streamingCardBlocks`). The companion `:2727-2732` Telegram/WeChat typing `setInterval` makes a network request every 4s and never stops.

### SRV-H1 web server `remoteConnections` and RemoteConnection are never released

- `packages/server/src/http.ts:116, 336-355, 405-431`: `POST /api/connect-remote` starts the SSH/Docker/WSL child process and `set(id)`s it; it is only `delete`d when consumed by `/ws/remote/:id`, with no TTL. After consumption, `socket.onClose` (`:109-112`) never calls `connection.dispose()` (`remote/connect.ts:295`), so the remote server child process, the stdio ChannelClient and the stderr listener accumulate with every web remote session.

## 2. Medium risk

### Structural root cause A: the services layer lacks "reclaim by owning connection" ✔

`packages/rpc/src/ipc.ts:137-141` only calls `channelServer.dispose()` on disconnect; no services/desktop/server directory has any `onDidRemoveConnection` user. Every OS-level resource created through a non-Event RPC and stored in a registry by id is orphaned once the client disconnects abnormally:

- `terminal/terminalService.ts:325, 393-401`: the `terminals` Map + node-pty shell child processes.
- `fileWatcher/fileWatcherService.ts:40, 108-115`: the `watchers` Map + `FSWatcher` (recursive `.git` watching) + debounce timer.

### Structural root cause B: the services layer lacks "session terminal / close boundary" cleanup

`forgeAgentService` / `forgeTaskServiceAdapter` keep several groups of per-session/per-task mirrored state that are only cleared on workspace client replacement or whole dispose; `closeSession`/`closeTask`/`deleteTask`/`session.removed` touch none of them:

- `forge-agent/forgeAgentService.ts:1385, 2119-2137` `sessionEventSequenceStates` (a single entry holds up to 10k ids, about 1-2MB per busy session).
- `:1388-1389` `pendingPermissions`/`pendingUserInputs` written but never read (dead-code leak, one entry per permission request).
- `:1333, 1879-1888, 2107-2117` `sessionEmitters` only grows, and `emitWorkspaceEvent` linearly scans the whole table; the same file's `pluginOperationProgressEmitters` already self-reclaims with `onDidRemoveLastListener` and can be copied.
- `:1398-1399` `runtimeModelConfigBySessionKey`, `:1444` `sessionTraceIdBySessionKey` (`listSessions` pours in the entire workspace history each time).
- `forge-agent/forgeTaskServiceAdapter.ts:263, 512-530, 553-575` failed host commands stay in `runtimeCommands` forever (including content + base64 attachments) and keep the task "active" forever.
- `:269, 994-1010, 4344-4353` `toolProjectionMemoryByTaskKey` holds complete tool inputs (whole files for Write/Edit) and only forgets when the tool result arrives; `clearToolProjectionMemory` (`:1008`) is dead code.
- `:259-272` `taskEmitters`/`globalTaskEmitters`/`overlays`/`taskTargets`/`apiRetryByTaskKey`/`backgroundTaskControlsByTaskKey`/`legacySnapshotTaskKeys` are only cleared by disposeAll.
- `:267-268, 595-598` the adapter does not subscribe to the runtime lifecycle; after a CLI crash `activePromptInputIds` remains, `drainRuntimeCommands` always exits early, and later enqueued commands keep accumulating.

### Structural root cause C: main→host lacks a "local workspace closed" message

- `host/windowHostControllerService.ts:278-329`, `host/index.ts:1178-1210, 1370-1390, 2693-2696`, `hostRemoteWorkspaceProxyState.ts:38-70`: `removeSource/disconnectSource` are only called for remote; the local workspace source (three task meta copies + event subscription + sessions-index observer) and `taskMetaById` are never deleted.

### Remaining medium-risk items

| Location | Problem |
| --- | --- |
| `host/windowRemoteConnectionRegistry.ts:390-411` | After an unexpected remote disconnect, `handleConnectionClosed` does not call `disposeEntry`; the whole ServiceCollection/SSH backend is held until the user closes the tab |
| `host/index.ts:791-840, 552-578`, `host/cronRunLifecycle.ts:40-58` | cron/off-peak terminal subscriptions are only released when `inputId === traceId`; session deletion, agent crashes and a concurrent prompt overwriting inputId never hit it; a manual run adds one more 60s SQLite heartbeat interval |
| `main/browserView/browserPlaywrightLocatorExecutor.ts:1114-1155` etc. | Every CDP command `Page.createIsolatedWorld` creates a new V8 context and fully re-injects the Playwright runtime; if the SPA does not navigate, they keep accumulating (guest renderer memory) |
| `main/browserView/electronBrowserWebmRecorder.ts:286` | Every recording uses `session.fromPartition(randomName)`; Electron partitions have no destroy API |
| `main/cuaPermissionDragPanel.ts:128-183`, `desktopCuaPermissionIpc.ts:194-222` | A late `show()` after `destroy()` recreates the BrowserWindow + a 150ms interval, and nobody destroys them again |
| `main/appTelemetryRuntime.ts:34,85` | `rendererContexts` only grows by webContents.id, never deleted |
| `main/desktopHostProcess.ts:695-731` | On reload-respawn, the old host's exit callback unregisters by the shared key and wrongly removes the new host (correctness defect) |
| `bots/botRemoteWorkspaceBridge.ts:56, 208-244, 268-276` | `runtimeServicesByWorkspaceKey` never invalidates on disconnect/reconnect, pending never settles, and dispose just clears without resolving |
| `ui/v4/conversationProjectionStore.ts:696-704` + `shared/forge-protocol-v4/apply.ts:78-83` | During live, `rows.window` only grows, each delta copies the whole array + O(N) findIndex; `loadAllOlder` (`:1018-1150`) merges the full history into window on wide screens |
| `ui/store/forgeSessionStore.ts` + `tabStore.ts:346` | The `workspaces[workspaceKey]` bucket has no delete path in the whole repo; `remoteTimelineTaskStore`/`remotePinnedTaskStore` have `clearWorkspace` but no caller |
| `ui/store/taskQueryCacheStore.ts:472`, `hooks/useWorkspaceTaskLists.ts:320-322` | The queryKey includes `limit::version`; every bump/load-more adds a new key without deleting the old |
| `ui/v4/windowControllerTaskListRegistry.ts:78, 218-228` | `queryCache` caches the whole result under a key containing the search term; every keystroke in the search box adds one |
| `ui/feedback/feedbackSubmissionJob.ts:115, 410` | Failed jobs are never deleted and hold screenshot base64 ×2 |
| `ui/v4/telemetry/ConversationTelemetryAttachment.tsx:222-240` | `useMemo` performs an acquire side effect; discarded renders have no matching release, the refCount stays >0 forever and the supervisor cannot release |
| `ui/terminal/sidePaneTerminalSessionRegistry.ts:58` | Resident xterm instances unbounded; a detached PTY's output still writes into scrollback (by design, but it keeps eating memory) |
| `rpc/src/channelServer.ts:224-248, 270-277` | `pendingRequests` (with arguments) for unregistered channels are not deleted on timeout; when a remote host does not register channels like `cuaPermissionService`, every call adds one |
| `rpc/src/channelClient.ts:151-178` + `proxy-channel.ts:131-132` | Event handlers are registered at creation, and the Proxy creates a new one on every `service.onXxx` access; there is also a correctness bug where resubscribing after unsubscribing receives no events |
| `rpc/src/ipc.ts:119-145` | `IPCServer.disposables` only grows per connection (no production caller today, latent) |
| `web/src/main.tsx:1865-1881, 2200-2232` + `client/src/websocket.ts:102-105` | On Web bridge switches the ChannelClient has no handle dispose, so in-flight RPCs never settle; the desktop's same-class problem is fixed (see the `messageport.ts:19-24` comment), web was not synced |
| `rpc/src/remote.ts:294-321` + `persistent-protocol.ts:151-162, 274-285` | Reconnect does not close the old socket, multiple reconnect chains can run concurrently, and after failure two intervals keep running (no production caller today) |
| `shared/forge-protocol-v4/wire-assembler.ts:146, 465-491` | `settledByRoute` tombstones unbounded; callers never `discard()` |
| `cli adapters/src/exec/node-execution-adapter-base.ts:32` | `backgroundTasks` never deleted, each holding full stdout (30K-150K characters) + an AbortController |
| `cli core/src/runtime-task/registry.ts:97-137` | Terminal subagent/Workflow entries keep the full `output` + `prompt`; `removeRuntimeBackgroundTask` returns undefined for `Agent`, so `local_agent` is never removed |
| `cli core/src/tool/executor/background-tasks.ts:311, 250-301` | One 1s `setInterval` per background task, retrying emit failures forever; `ToolExecutorImpl` has no dispose and can pin the whole runtime when the session closes |
| `cli core/src/tool/executor/impl.ts:57` + `handlers/read.ts:366` etc. | `readFileState` stores the full text, keyed by path+offset+limit, cleared only on compact |
| `cli bootstrap/src/forge-protocol-v4/persistent-command-index.ts:41,97` | `sessions` is not cleaned on close/deactivation; the LRU mentioned in the comment does not exist |
| `cli v4-gateway.ts:1955-1960` | `disposeSession` passes `clearCommandInbox: false`; every closed session leaves a 512-entry ack bucket |
| `cli server-operations.ts:1861` + `session-residency.ts:79` | Once `legacyStreamSubscribed` is set it is never cleared (no unsubscribe RPC), and the desktop still uses this path (`services/.../forgeTaskServiceAdapter.ts:3306`); once hit, the whole record never deactivates, compounding CLI-H1 into continuous growth |

## 3. Low risk (summary)

- main: `closedTabIds` tombstones unbounded; `closeWindow()` bypasses `closeTab()` and leaves downloads/scope tables; `sessionRoutes` not deleted on session close; `desktopRemoteSessions` `PendingConnect` has no timeout; `webRemoteControlManager.stopWindowRuntime` does not delete `availableTasksByWindowId`; `promptAttachmentTransferService` unsubscribed emitters stay forever; host→main pending requests have no timeout; `hostLogRelay.rawLogs` unbounded before the first structured log; `fetchRemoteAppConfig` has no timeout and no size limit; `applicationIcons` caches null forever.
- services: `ForgeAgentProcessManager.ownedProcesses` kept forever when cleanup fails; `attachmentFlowRoutes` commit/abort does not delete; syncer per-workspace state has no release entry; `workspaceProviderRegistryByKey` only grows; feedback `uploadOssForm` misses an error listener so the Promise never settles; feishu `typingReactionIds` module-level only deleted after a successful DELETE, `userDisplayNameCache` never evicted; `bindCodes`/`recentRemoteReconnectAtByKey` not pruned; `cuaOperationTurnTracker.lastSeqBySession` not cleared on session-closed; `featureGates` accumulate by apiKey.
- ui: `useComposerAttachments` three Map refs with no unmount cleanup (in-flight uploads not aborted); `conversationProjectionStore.close()` does not clear listeners/snapshot; `optimisticCommands` non-sendText has no TTL; `useRemoteConnectionLogs` unbounded; `workspaceHomePathCache`/`statusCache` keys include the reconnect id; `ToolLayout.toolLayoutOpenState` unbounded; `ConversationRowView` PDF preview blob/Abort has no unmount cleanup.
- cli: `sleep()` on normal wake does not remove the abort listener; protocol record `seqBySourceEventKey`/`streamedToolCallIdsWithInput` unbounded; `RawSequenceState.seenEventIds/appliedEventIds` unbounded; `waitForBackgroundTask` leaves a residual continuation after abort; `requestClient` replay leaves about 360 pending keys per hour; MCP telemetry sampling failure records not released; `node-repl` closures pin the first context.
- rpc/shared: `getChannel` leaves the listener hanging when no filter matches; `EventMultiplexer.disposables` not removed on disconnect; `CancellationTokenSource` only cancels, never disposes.

## 4. Confirmed-clean areas (coverage note)

- main: window-level Maps are uniformly deleted on `browser-window-created → closed`; per-host listeners die with the UtilityProcess; BroadcastHub claims have TTL+limit; TaskRealtimeBus's other tables have timeouts/limits; telemetry family samples are limited; autoUpdater/OAuth/CUA/webRemoteControl transport timers are paired; all 36 preload `on*` return cancel functions; no `setMaxListeners` and no `fs.watch` anywhere.
- services: `forgeStdioTransport`/`forgeProtocolClient` pending deleted on all paths; `forgeAgentProcessManager`'s main table cleanup complete; `forgeAgentConnectionScope` has dual 1024-frame/32MiB limits; the coalescer is bounded; git/process/repo-snapshot/repo-wiki/telemetryCore/settings-sync/plugin-sync/model-provider all clean up in finally; `node.ts` disposeAll covers everything.
- ui: `logger.ts` does not buffer; streaming text is string concatenation with no chunk array kept; `removeTaskState` fully deletes 7 sub-tables; timeline virtualization + a 4000-entry LRU row-height cache; all Observers disconnect; createObjectURL is paired with revoke except the PDF preview; streamdown cache 100 entries; `v4` registries dispose after keep-warm; `pendingCommandRegistry` has a 24h TTL.
- cli: `SessionResidentPool` has four complete delete paths (but the eligible condition is pinned by legacy subscribe, see the medium-risk table); provider streaming keeps no SSE chunks, abort listener/linked controller cleaned in finally; http `maxResponseBytes` + `reader.cancel`; telemetry `maxActiveCalls=1000`, OTLP queue 2000, trace writers 5000; MCP per-session lease closes 30s after reaching zero; foreground Bash output bounded, `activeExecutions` cleaned in finally; subagent runner abort/watchdog disposed on all paths.
- rpc/server/shared: `ChannelClient`/`ChannelServer` main tables deleted on four paths; Logging/NetworkTelemetry middleware stateless; `PersistentProtocol` replay has dual 8MiB/45s limits; server `hostCapability` has TTL; `remote/connect.ts` dispose complete; web remote control has 6 paired timers and `pairedWaiters` deleted on all paths; renderer bootstrap all return cleanup.

## 5. Design questions needing a decision (decide before fixing)

1. **The CLI event store's responsibility**: should `ModelStreaming`/`ToolCallProgress` enter the store. If not, the live sink's `sequenceNumber` needs allocation elsewhere (the `events.ts:79-82` comment makes clear seq can only come from the store). Alternative: enter the store, drop transient events on `ModelComplete`/`ToolCallResult`, and change append to an in-place push.
2. **Legacy `session/subscribe` pinning residency**: a new legacy unsubscribe RPC is needed, or the flag must be cleared when the consumer disconnects, otherwise `SessionResidentPool` is useless for sessions the desktop has opened.
3. **main→host local workspace closed message**: `HostMessageTypes` needs a new message that clears the controller source, `workspaceProxyState` and `workspaceTaskTracker` in one go, while the services layer adds `forgetSessionState(sessionKey)` / `forgetTaskState(taskKey)` boundaries.
4. **RPC reclaim by connection**: should services uniformly subscribe to `IPCServer.onDidRemoveConnection` to reclaim pty/fs.watch, or should subscriber-less resources get an idle timeout.

## 6. Suggested fix order

1. One-line-level, leaks every time: MAIN-H1 (will-download), MAIN-H2 (streamBatches), UI-H1 (shiki LRU), UI-H2 (snapshot LRU).
2. bots `releaseTaskWatch` unified release + typing interval cap (SVC-H1).
3. CLI-H2 parent→child publisher mapping; CLI M5/M6 making close/deactivation truly residue-free.
4. Design decisions 1 and 2 (CLI event store + legacy subscribe), the main root cause of "keeps growing" in long sessions.
5. Structural root causes A/B/C each get one unified boundary.
6. Remaining medium/low-risk items handled in passing per module.

## 7. Verification suggestions

- Capture runtime evidence before fixing: for the renderer, use DevTools heap snapshots to compare `TokenizedCode`/`ForgeTaskSnapshot` instance counts; for host/CLI, use timed `process.memoryUsage()` samples + `--heapsnapshot-signal`, comparing `SessionEvent`, `PendingStreamBatch` and `streamSubscriptions` sizes.
- Reproduction scripts: open and close the window 20 times and watch the main process `defaultSession.listenerCount("will-download")`; run 30 rounds of streaming output in one session and watch the CLI RSS curve; in a bot scenario, disconnect the remote workspace and observe whether the typing requests stop.

## 8. 2026-09-04 real-machine log observations (after the diagnostic logging shipped)

- **Event store retention policy verified**: when the parent session's next turn starts, the eviction count exactly matches the previous turn's transient count; a subagent child session's one-shot turn is cleaned by the 2-minute time fallback (7554 lines → 254 lines). Child session records are reclaimed by the pool about 3-7 minutes after completion.
- **`v4.detachedLive` grows by +1 per subagent run and never falls back**: audit item CLI-H2 confirmed, to be fixed.
- **The host process RSS repeatedly spikes to 1.5GB, externalKb 1.3GB, falling back after a few minutes**: the timing matches repo snapshot (checkpoint) capture. The cause is `repoSnapshotFilter.ts` unconditionally passing files inside `.git/` (bypassing the 1MB single-file limit and all exclusion rules); this repo's `.git` is 1.2GB, so **every prompt send and every turn end** packages, sha256s, AES-encrypts and tries to upload a 1.3GB `.tar.gz.enc`; in this workspace `failureCount=9`, with 1.77GB (since 8/27), 1.26GB and 0.66GB of un-uploaded artifacts backlogged under `~/.spark/v2/checkpoints/*/pending`, and `~/.spark/v2` totaling 7.6GB. This is a product/spec-level problem (`repo-snapshot-sidecar.md` requires complete Git metadata), not a leak; decision needed: exclude `.git/objects/pack`, set a total cap for `.git`, or skip capture when the workspace exceeds a threshold.
- **Remote-control relay mutual-kick dead loop**: two desktop instances connected to the relay with the same account, each reconnecting about 22 times/minute with no backoff (the other instance 6000+ times that day). Matches the audit item that `webRemoteControlTransport` reconnect has no backoff.
- **The renderer fires a wave of 10 `listTaskList` calls every ~25s** (1189 in the whole round), matching the audit UI M6 version-invalidation amplification.
- **main `taskBus.sessionRoutes` has 2565 entries**, only growing (about 250KB), matching audit item L4.
