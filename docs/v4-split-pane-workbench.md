# v4 multi-pane cross-workspace workbench (split screen, phase 2)

Status: **all entry points are offline (2026-10-16)**. The two entry points, dragging a Task list item to the edge of the conversation area to create a split,
and the sidebar session item "Open in split screen", were removed together with the Side Pane full view (`docs/ui/side-pane-full-view.md`);
the pane chrome's "Split right / Split down" buttons have not been shown since 2026-07-13.
Existing split layouts and workbench groups are still rendered, focused and closed as this document describes, with no migration.
Dragging a Task list item onto a project to move the task is not affected.

## Goals

Upgrade M5(5)'s "1+1 left/right split in the same workspace" to an "N-pane workbench":

- The layout goes from the single value `splitPane` to a **binary split tree** (the VS Code editor groups model): any pane can split right/down, and nesting gives a 2x2 grid. The leaf cap is `MAX_WORKBENCH_PANES = 4` (aligned with the 06-ui performance acceptance baseline "4 panes streaming at once without dropped frames"; it is also the soft cap on CLI child processes in the host).
- Pane binding is upgraded to `(workspaceScope, sessionId)`: a pane carries its own workspace ownership and is **no longer limited to the same workspace**; local and remote (SSH/WSL/Docker) workspaces can be combined freely.
- The connection layer adds `workspaceConnectionRegistry`: it reuses `transport + SessionDataLayer` by reference count keyed on `endpointKey + workspaceKey` (same shape as `sessionsIndexRegistry`, plus a 30s keep-warm layer).
- The primary pane (`workspace-main`) stays shell-driven (bound to `activeTaskId`, switching with the workspace tab); the other panes are self-managed by `paneLayoutStore` and **persist across tabs**, so tabStore and its ~46 `activeTabId` consumers need zero changes.

## Connection topology

```text
window renderer                          host / 远程 host                  CLI 进程
  pane(A/s1) ─┐
  pane(A/s2) ─┼─ workspaceConnectionRegistry
  pane(B/s3) ─┘   Map<endpointKey+workspaceKey,
  pane(R/s4) ─┐       { transport, SessionDataLayer, refCount, keepWarm }>
              │        │
              │        ├─ 本地 scope ──→ base services.zcodeAgentService ──→ base local host
              │        │                   └─ processesByWorkspaceKey ┬─→ agent(A)  conversation/s1,s2
              │        │                      （每 workspace 一个 CLI）└─→ agent(B)  conversation/s3
              │        └─ 远程 scope ──→ sessionsById[remoteSessionId].services ──→ remote host ──→ agent(R)  conversation/s4
              └─ 远程连接不在场 → 断连代理（rejects）→ pane 进 error/等待连接态，不另起 runtime
```

Key points:

- The conversation topic contains only the sessionId (`conversationTopic`). Workspace isolation relies on the host bucketing by workspaceKey into separate CLI processes plus downstream frames filtered by the workspaceKey emitter, so the protocol surface supports concurrent subscriptions to N workspaces in one window with **zero schema changes**.
- Multiple panes with the same workspaceKey + endpointKey share one transport + one SessionDataLayer (multiple panes on the same session converge to a single subscription through the in-layer refCount, without triggering a CLI `(connectionId, topic)` resubscribe replacement).
- A remote pane's services reuse `remoteWorkspaceSessionStore.sessionsById` (the existing multi-connection Map). When the remote connection drops, `useWorkspaceServices` gives a disconnected proxy (all RPCs reject), and a failed subscription lands in the projection store's error state → the pane shows a reconnect/waiting placeholder. Starting a separate SSH/runtime for a pane is **forbidden** (remote-control protection constraint).

## Layout layer: binary split tree (paneLayoutStore v2)

```text
LayoutNode = Leaf { paneId }
           | Split { id, direction: "row"|"column", ratio, first, second }

ratio = first 占比，clamp [0.25, 0.75]（沿用一期 splitRatio 语义，每个 Split 节点独立一份）

单 pane:          leaf(main)
左右分屏:         split(row){ leaf(main), leaf(pane-1) }
2x2 网格:         split(row){ split(col){ leaf(main), leaf(pane-2) },
                              split(col){ leaf(pane-1), leaf(pane-3) } }
```

- State: `{ root: LayoutNode, panes: Record<paneId, PaneBinding>, focusedPaneId }`; the primary pane (`workspace-main`) is a reserved leaf, **not in `panes`**, and its binding keeps using the shell props (activeTaskId).
- `PaneBinding = { workspaceScope, sessionId | null, restoredUnvalidated? }`；
  `workspaceScope = { workspacePath, workspaceIdentity?, remoteSessionId? }`。
- **`workspaceScope` semantics = the primary workspace that owns the session, and it is the connection routing key**; it is not "all paths the session can reach" (see cross-workspace session compatibility below).
- The workspaceKey convention is unified as `workspaceIdentity?.trim() || workspacePath` (Workspace Identity constraint).
- All transition functions are pure and return the original reference on no-op: `splitPaneAt` (no-op when the leaf count hits the cap), `closePane` (primary cannot be closed; the parent Split collapses into the sibling node), `bindPaneSession`, `setSplitNodeRatio`, `focusPane`, `confirmRestoredPaneSession`.
- The Focus layer is unchanged: `focusedPaneId` is a single value; when the focused pane is not in the tree it falls back to the primary. Global shortcuts (Esc stop, add-to-chat) route to the focused pane (06-ui split rule 4).
- Phase 1's rule "do not render when the split belongs to another workspace" is **deleted**: a pane carries its own workspace and is always rendered, persisting across tabs.

### Persistence v2 and migration

- Key `zcode-v4-pane-layout:v2`: the whole tree + `panes` bindings (scope + sessionId) + `focusedPaneId`. `restoredUnvalidated` is not persisted; on restore it is added for any non-empty sessionId.
- Compatible read of v1 (`zcode-v4-pane-layout:v1`, single-value splitPane): v1 stored only `workspaceKey`, so it migrates to `split(row){ main, split }` (scope.workspacePath = workspaceKey) only when it is a trusted local path (`/...` or `X:\...`), otherwise it is dropped back to a single pane. Corrupt data is dropped wholesale back to the initial layout (keeping phase 1's sanitize philosophy, no partial rescue).

## Connection layer: workspaceConnectionRegistry

- Module-level registry (same shape as `sessionsIndexRegistry`): key = `endpointKey(remoteSessionId ?? "__base__") + workspaceKey`.
- `acquireWorkspaceConnection(scope, agentService)` → `{ layer, transport, release }`; the first reference creates `createAgentConversationTransport + SessionDataLayer`, and once refCount reaches zero it is disposed after a **30s keep-warm** (to avoid jitter from pane close/open and layout dragging).
- An entry remembers the `agentService` reference that created it: when the same key is acquired again and the service reference has changed (remote disconnect→reconnect swaps in new services), the old entry is invalidated at once and removed from the registry (existing leases keep holding it until release), and the new entry is rebuilt with the new service, so reconnect recovery needs no manual refresh.
- Services resolution belongs to the React layer (`useWorkspaceServices(path, remoteSessionId, identity)` inside `V4PaneConversationProvider`): when the remote target is disconnected it gets the disconnected proxy, and a failed subscription → pane error state + retry button; it **does not fall back to base services** (so a remote task is never queried by the local host).

## per-pane Provider

- `V4PaneConversationProvider({ scope, isShellWorkspace, children })`: wraps each pane.
  - `isShellWorkspace = the pane scope's workspaceKey === the shell's current workspace`: when true it uses the context services directly (byte-for-byte the same as phase 1 behavior; the web wide-screen remote-control shell also takes this path), otherwise it resolves by scope through `useWorkspaceServices` (cross-workspace panes can only be created from the desktop entry).
  - It wraps `ServiceProvider services={paneServices}` inside: hooks in the pane subtree such as attachment upload and the sessions-index guard use the pane's own accessor.
  - The context shape is unchanged (`{ layer, sendCommand, attachmentPut }`), and `SessionPane` is unaware of it.
- The phone `/remote` `V4ChatPane` (single pane, no split) keeps using the original `V4ConversationProvider` (built directly per workspace), and the remote-control replayable chain is untouched.

## Restore guard (generalized per pane)

```text
恢复时序（每个 restoredUnvalidated pane 独立）：

localStorage ─→ paneLayoutStore(v2 恢复, 补 restoredUnvalidated)
                    │
V4PaneWorkbench ────┼─→ pane 渲染（先渲染，不阻塞）
                    └─→ PaneRestoredGuard(pane scope)
                          acquireSessionsIndex({ workspaceKey, endpointKey: remoteSessionId })
                          等首个真 snapshot（workspaceId !== null）
                            ├─ session 在场 → confirmRestoredPaneSession(paneId)
                            ├─ session 已删 → closePane(paneId)
                            └─ 订阅失败/远程 endpoint 不在场 → 不判定，pane 保留为
                               error/等待连接态（交由 pane 自身 retry 兜底，不误关）
```

Contract with the data layer: **a session appears, and only appears, in its primary workspace's sessions-index**, so the guard is complete when it looks up by the pane's primary workspace scope (this still holds after cross-workspace sessions land).

## Entry points

- Dragging, the sidebar session item "Open in split screen" and a plain session click all enter `workbenchSessionPlacement`: a pure resolver decides current guard, focus existing, split draft, create/extend group or replace focused pane, and the executor then commits in the order "pane/group owner updates first, shell active syncs after". Dragging accepts only an actual split decision and passes in the hit side/anchor; right-click defaults to right and allows focus existing; a plain click uses the selection intent. A task item carries the full workspacePath/workspaceIdentity/remoteSessionId, and cross-workspace equality uses workspaceKey. The entry gate `V4SplitPaneEntryProvider` (desktop shell and not remote control) is unchanged in semantics.
- Pane chrome (2026-07-08 ruling): no more horizontal header bar that takes layout height. The split entries "Split right / Split down" (draft, bound to the current pane's workspaceScope) and "Close pane" (the primary has no close) all sit in a floating action group at the pane's top right, so they do not crowd the first line of conversation content. For a pane that is non-primary and whose workspace ≠ the shell's current workspace, the workspace-name badge goes to the left of the same floating group (plus a host marker for remote). The badge is a pure display slot, and the future "A +2" multi-path badge for cross-workspace sessions will extend here.
- **Temporarily offline (2026-07-13)**: the conversation area's pane chrome no longer shows the "Split right / Split down" buttons; the underlying binary layout, the split callback interface, close pane, the workspace badge and the sidebar "Open in split screen" entry are kept, so restoring the chrome entries later needs no state or protocol migration.

## Compatibility with "cross-workspace sessions" (future input, groundwork in this phase)

A future cross-workspace session = one primary workspace + several auxiliary paths (extra directories the agent can operate on), with primary/auxiliary on the same endpoint and the relation recorded in the data layer. This phase pins down four points:

1. The semantics of `PaneBinding.workspaceScope` are fixed as the **primary workspace** (the connection routing key); auxiliary paths are a session property (delivered via projection/sessions-index) and do not enter the layout layer, so `paneLayoutStore` needs zero schema changes then.
2. The connection registry routes by primary workspace (a cross-workspace session is still single agent, single connection); no API hook for "multi-workspace connection aggregation" is left.
3. workspaceKey equality is used only for ownership/isolation, never for deriving "path capability"; the UI presentation of auxiliary paths is a pure display increment.
4. The primary/auxiliary same-endpoint constraint is guaranteed by the creation entry; the pane workbench makes no cross-endpoint aggregation assumption.

Protocol extension path (additive then, existing fields unchanged): the `createSession` payload adds `auxiliaryPaths?`; the sessions-index item exposes the primary/auxiliary relation.

## Protocol surface memo (conclusions for this phase)

- **Zero schema changes**. The implementation gap that was filled: the CLI `v4-bridge.createSessionRecord` `workspaceId` is upgraded from "always treated as a local workspacePath" to being resolved through the remote identity counterpart (the `buildRemoteWorkspaceIdentity` family, never hand-concatenated), a prerequisite for a draft in a remote pane creating its session on first send.
- The `visibility: foreground/background` subscription field is reserved in the protocol but not consumed by the CLI; if 4 panes streaming at once drop frames in real measurement, tier the CLI flush by visibility (additive).
- conversation subscribe has no `subscriberScope` (the host process has a single connectionId and one subscription per topic is already converged); add it, following sessions-index, only when "multiple independent subscription consumers on the same session" appear in the future.

## Implementation change surface list (in landing order)

| # | Touchpoint | Change |
| --- | --- | --- |
| 1 | `packages/ui/src/v4/paneLayoutStore.ts` | Rewrite as v2: binary split tree + `panes: Record<paneId, PaneBinding>` + persistence v2 (`zcode-v4-pane-layout:v2`) and v1 migration; delete the `splitPaneForWorkspace` visibility rule. A new pane id is the largest `pane-<n>` sequence number in the tree + 1 (v1 migration keeps the `split` id) |
| 2 | `packages/ui/test/v4PaneLayoutStore.test.ts` | Rewrite the unit tests: tree operations/cap/collapse/v1 migration/focus fallback/persistence round trip |
| 3 | `packages/ui/src/v4/workspaceConnectionRegistry.ts` (new) | Reference count + 30s keep-warm + agentService generation invalidation; pattern follows `sessionsIndexRegistry.ts` |
| 4 | `packages/ui/src/v4/V4ConversationContext.tsx` | Add `V4PaneConversationProvider` (registry lease + pane-level `ServiceProvider` wrapper + `isShellWorkspace` uses context services); the original `V4ConversationProvider` is kept for the phone `V4ChatPane` |
| 5 | `packages/ui/src/v4/V4WorkspaceChatArea.tsx` | Rewrite as recursive split-tree rendering; generalize `SplitPaneDivider` (direction-aware + per-node CSS variable `--v4-split-<nodeId>`, dragging still writes directly via rAF with zero re-renders); componentize the per-pane restore guard (`PaneRestoredGuard`) |
| 6 | `packages/ui/src/v4/SessionPane.tsx` | The Esc-stop and add-to-chat listeners change from "primary only" to "focused pane" (06-ui split rule 4); pass through new split/close/badge props |
| 7 | `packages/ui/src/v4/ConversationHeader.tsx` | Change "Split / Close split" to "Split right / Split down / Close pane" + workspace badge (shown when non-primary and ≠ the shell's current workspace, plus a host marker for remote); copy goes into i18n for both languages |
| 8 | `packages/ui/src/v4/workbenchSessionPlacement.ts` / `V4WorkspaceChatArea.tsx` / `app-shell/WorkspaceShellLayout.tsx` | Dragging, right-click split and plain click share the placement resolver/executor; entries provide only intent, side, anchor and the full workspace scope, and are disabled when leaves hit the cap and the target has no existing ownership |
| 9 | subagent child details | Already moved to the workspace right-side tabs and no longer enter the split-pane workbench; ordinary session "Open in split screen" is unchanged |
| 10 | `packages/ui/src/v4/index.ts` | Update the export surface (replace old and new transition functions/types) |
| 11 | `apps/spark-cli/packages/bootstrap/src/zcode-protocol/v4-bridge.ts` | `createSessionRecord`'s `workspaceId` is resolved through the remote identity counterpart (the `buildRemoteWorkspaceIdentity` family), with unit tests added; a prerequisite for a draft in a remote pane creating its session on first send |
| 12 | the three historical `conversation-session-v4-split*.test.ts` | Deleted on 2026-07-13 because the explicit buttons went offline; regression coverage of the Task list drag entry still needs maintenance |

Surfaces left untouched: `tabStore` (and its ~46 `activeTabId` consumers), the `splitPaneEntryContext` gate semantics, the phone `/remote` `V4ChatPane` chain, the `zcode-protocol-v4` schema, and the host/services layer (the `processesByWorkspaceKey` bucketing is ready).

Key facts verified (can be relied on directly when implementing):

- Host-side `conversationFrameEmitters` / `processesByWorkspaceKey` are both bucketed by workspaceKey, with no single-value assumption for concurrent subscriptions to N workspaces in one window;
- `remoteWorkspaceSessionStore` already has the `sessionsById` multi-connection Map and `resolveRegisteredWorkspaceServices`; but when the remote target is disconnected it **must** take the `useWorkspaceServices` disconnected-proxy path and must not fall back to base services;
- `sessionsIndexRegistry` is already isolated by `endpointKey + workspaceKey`, and the per-pane restore guard can reuse it directly;
- Existing e2e contracts: `v4-pane-shell-<paneId>` (`data-pane-id`/`data-focused`), `v4-session-pane-<paneId>`, `TID_V4_SPLIT_OPEN/CLOSE/DIVIDER`, the sidebar `TID_V4_TASK_OPEN_IN_SPLIT`, and the localStorage key (v1→v2 needs the helper constant synced).

## Verification baseline

- Unit tests: the paneLayoutStore v2 state machine (tree operations/cap/collapse/v1 migration/focus fallback/persistence round trip), workspaceConnectionRegistry (count/keep-warm/service generation/reuse).
- E2E (testid contract): the dynamic paneId suffix on `TID_V4_PANE_SHELL`/`TID_V4_SESSION_PANE` is unchanged; the divider `TID_V4_SPLIT_DIVIDER` carries data-split-id; the main flow (open split→draft first send binds→drag wider→refresh restores→close) reuses the existing three split e2e tests.
- Performance baseline (06-ui): interaction stays smooth with 4 panes streaming output at once.
- Verification items still to add: a real-device SSH regression for remote panes (disconnect placeholder/reconnect recovery/remote draft session creation).
