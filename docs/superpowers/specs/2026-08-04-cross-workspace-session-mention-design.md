# `#` cross-Workspace conversation Mention

## Feature Summary

| Field                 | Value                                                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Change                | The Composer `#` panel aggregates all opened or restored workspaces under the current session store authority, and limits the visible candidates of each workspace to 20 |
| Change layer          | `option-source + presentation`                                                                                           |
| User-visible surfaces | The `#` sessions panel of `MentionPlugin`                                                                                |
| Existing docs         | `docs/ui/mention-panel-layout.md`、`docs/session-context-tool.md`                                                        |
| Existing code owners  | `sessionsMentionProvider`、`useWorkspaceSessionsIndexItems`、Tab Store、remote workspace service resolver                |
| Out of scope          | The `@` conversation candidate scope, rewriting canonical mentions, moving sessions across Hosts, Agent/protocol changes, stream/queue/snapshot/replayable semantics |

## Product boundary

The user asked that `#` be able to select conversations in all workspaces. This feature defines "all workspaces" as the workspaces in the current window's task area
that are opened or restored at startup and share the same session store authority as the current composer:

- Although `@` also reuses the session provider in the current code, it is not the entry of this change; it continues to query only the current workspace.
- `#` shows at most 20 candidates per workspace. With an empty query it takes the 20 most recently updated of that workspace; with a query
  it first completes matching over all historical sessions, then takes the first 20 of the matches for each `workspaceKey`, so older sessions are still searchable.
- This cap constrains only the renderer candidate results, and does not change the sessions-index subscription, snapshot or persistence protocol.

- A local composer can select sessions of all local workspaces under the current window-scoped Local Host. Multiple local
  Agent processes share the same SQLite session DB, and after selection the Agent can read by `sessionId` with `ReadSession`.
- A remote composer can select sessions of several workspaces under the same `remoteSessionId` / Agent service authority.
- Between the local and remote Hosts, and between two different remote Hosts, the session DB is not shared. This round does not show the sessions of another authority,
  to avoid generating dead references that can be selected but cannot be read.
- A disconnected remote workspace does not fall back to the local service; it re-enters the candidates only after the corresponding remote attachment is restored.
- Closed workspaces, or those not restored in the current window, are outside the candidate scope; this round adds no global persistent workspace catalog.

```text
Composer trigger
        |
        +-- @ ----------------------------> 当前 workspace sessions-index（保持原行为）
        |
        +-- #
             |
             v
当前 composer workspace
        |
        v
解析 conversation storage authority
        |
        +-- Local Host / base service
        |      └-- 当前窗口全部 local workspace sessions-index
        |
        +-- Remote Host / remoteSessionId
               └-- 同一 remote authority 下全部 workspace sessions-index

其他 Host / 未连接 remote
        └-- 剪枝：不展示，不回退到 base service

聚合结果
  -> workspaceKey = workspaceIdentity?.trim() || workspacePath 去重 scope
  -> session id 去重
  -> 当前 workspace 优先
  -> 其余按最近更新时间
  -> 全量 query 匹配
  -> 每个 workspaceKey 最多保留 20 条
  -> 仍插入 [#Title](#sess_id)
```

## UI Surface Matrix

| User scenario         | Entry component                 | Candidate source                                                            | Local state                          | Validation/gate                                              | Commit result                   | Authority / persistence           | Multi-device boundary                                     |
| --------------------- | ------------------------------- | --------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------ | ------------------------------- | --------------------------------- | --------------------------------------------------------- |
| Pick a related conversation in `@` | `MentionPlugin` sessions group  | The current workspace's sessions-index (original behavior kept)             | Lexical trigger/query/selected index | Existing gates kept                                          | Insert the original session mention Markdown | The current Host's SQLite session store | Not changed this round                                    |
| Pick a related conversation in `#` | `MentionPlugin` sessions single group | sessions-index of the same-authority workspace tabs                         | Same as above                        | The remote workspace must have resolved `remoteSessionId` and the matching service | Same as above                   | Same as above                     | Desktop/Web/Mobile share the provider; delivery profile not changed |
| Search conversations across workspaces | `MentionPanel`                  | Title, session id, workspacePath, workspaceIdentity, model/provider keywords | query                                | Match all history first, then keep at most 20 per `workspaceKey` | Same as above                   | No new persistence                | The workspace label is compatible with Windows/macOS/Linux paths |

## Shared implementation and differing behavior

- `@` and `#` keep sharing one `useSessionsMentionProvider`, with the workspace scope policy passed in explicitly by the trigger; `@`
  uses `current-workspace` and `#` uses `same-authority-workspaces`, and the provider must not widen the scope unconditionally.
- `useWorkspaceSessionsIndexItems` keeps reusing subscriptions by reference count of `endpointKey + workspaceKey`; after the panel closes it releases
  this consumer's reference without affecting the sidebar's existing subscriptions.
- Candidate rows keep using `description` to show the workspace's last-level name; no new layout, color or font size is needed.
- Candidates of the current workspace rank before other workspaces; within each group they keep sorting by recent activity.
- The 20-item cap of `#` is counted independently per `workspaceKey` after query matching, and a global `slice(0, 20)` must not be applied to the merged result;
  otherwise the current workspace would crowd out other workspaces. `@` does not apply this limit and keeps the existing current-workspace behavior.
- The canonical mention, history parsing and the `sessionId` input of `ReadSession` keep only the session id, with no workspace field added.

## Impact relationships

| Rank           | Relation                                                    | Reason                                                                     |
| -------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| must-inspect   | `sessionsMentionProvider -> useWorkspaceSessionsIndexItems` | The single candidate scope construction point and live aggregation owner   |
| must-inspect   | Tab Store + workspace service resolver                      | Provides all known workspaces and prevents remote from being misrouted to the base service |
| should-inspect | `collectSessionMentionItems`                                | Already supports cross-workspace sorting, workspace label, search keywords and session dedup |
| invariant-only | `mentionMarkdown -> ReadSession`                            | The canonical and runtime read contracts must not change                   |
| invariant-only | desktop continuous / web remote replayable                  | Only widens the low-frequency sessions-index subscription set, without stitching the conversation stream or snapshot |
| evidence-only  | mention focused tests / sessions-index hook tests           | Prove scope, sorting, isolation and no pre-subscription behavior           |

## State Owners

| State / fact                | Authority                                          | Mirrors / caches        | Evidence                            |
| --------------------------- | -------------------------------------------------- | ----------------------- | ----------------------------------- |
| Current-window workspace set | window-scoped Tab Store                            | tab persistence restore | workspace tabs in the hook test     |
| remote workspace -> service | `remoteSessionId` + remote workspace session store | identity/path lookup    | Call counts of mock services on different endpoints |
| Session candidate facts     | sessions-index of each Host                        | shared registry store   | Snapshot/delta aggregation result   |
| session context content     | SQLite session store of the current Agent Host     | No cross-Host mirror    | `ReadSession` docs and store implementation |
| workspace isolation key     | `workspaceIdentity?.trim() \|\| workspacePath`     | scope/registry key      | Focused case of same path with different identity |

## Boundary Decisions

| Boundary       | Decision                               | Includes                              | Excludes / prunes                  | Source                              |
| -------------- | -------------------------------------- | ------------------------------------- | ---------------------------------- | ----------------------------------- |
| workspace set | Workspace tabs opened or restored in the current window | Local tabs, connected remote tabs     | Closed and unrestored historical workspaces | User request + current Tab Store authority |
| Host authority | Aggregate only the same Agent service/session store | local-local, same remote endpoint     | local-remote, different remote endpoints | `ReadSession` + SQLite store architecture |
| Sorting        | Current workspace first, the rest by recent update | Same title, same path with different identity | Global relevance re-ranking | Existing `collectSessionMentionItems` |
| Display budget | `#` at most 20 per workspace           | Empty query: latest 20; after query: first 20 of matches | Global 20; truncate first then search | 2026-08-05 user confirmation |
| canonical      | Keep `[#Title](#sess_id)`              | `#` (the original `@` behavior is also unchanged) | Writing workspace/endpoint into the mention | Existing runtime contract |
| delivery       | Not changed                            | desktop continuous, mobile replayable | stream/snapshot/queue changes      | Remote-control facts doc |

## Candidate Combinations and pruning

| Candidate ID | State                                                | Event                 | Expected effect                                           | Status   |
| ------------ | ---------------------------------------------------- | --------------------- | --------------------------------------------------------- | -------- |
| CWM01        | local draft, the window has workspace A/B            | Type `#` in A         | Sessions of both A and B appear, A first                  | accepted |
| CWM02        | remote draft, the same remote authority has workspace A/B | Type `#` in A    | Sessions of both A and B appear from the remote service   | accepted |
| CWM03        | local and remote workspaces both exist               | Type `#` in local     | Only local authority sessions appear, remote is not wrongly routed to the base service | accepted |
| CWM04        | Two remote authorities both exist                    | Type `#` in remote A  | Only A authority sessions appear, B does not enter the dead candidates | accepted |
| CWM05        | remote tab has not yet restored its service          | Open `#`              | No subscription to the local host; re-aggregate after the connection is restored | accepted |
| CWM06        | panel not enabled                                    | Ordinary composer render | No extra sessions-index pre-subscription               | accepted |
| CWM07        | local draft, the window has workspace A/B            | Type `@` in A         | Subscribe only to A, B does not enter the `@` conversation group | accepted |
| CWM08        | workspace A/B of the same authority each have over 20 sessions | Type `#` with an empty query in A | A and B each keep only the latest 20, and A cannot crowd out B | accepted |
| CWM09        | The matched session of workspace B is not within the latest 20 | Type `#` in A and search | Match all of B's history first, then show at most 20 among B's matches | accepted |

Pruning: theme, locale, task phase, model/provider, continuous streaming and replayable recovery are not crossed as a Cartesian product with the candidate scope;
they do not change the workspace authority. The Desktop local + remote endpoint focused tests serve as representatives, and the existing shared components
continue to cover responsiveness, theme and keyboard interaction.

## Acceptance

- When local workspace A opens `#`, it can search and select sessions of local workspace B; when `@` is opened it still shows only A.
- Sessions of the current workspace still rank before other workspaces, and the candidate row shows the source workspace name.
- With an empty `#` query each workspace shows at most the latest 20; when searching, historical sessions outside the latest 20 can still be found,
  and the matches of each workspace still do not exceed 20. The limit must not be mistakenly written as a global 20.
- The same path with different `workspaceIdentity` does not mix scopes; both Windows and Unix paths can show the last-level workspace name.
- Remote candidates subscribe only through the corresponding remote service; unconnected or other endpoints do not fall back to the base host.
- After selection the original session mention Markdown is still inserted; protocol, Agent runtime, queue, stream or snapshot are not modified.
- When the panel is not enabled no sessions-index subscription is added.

## Test handoff

- focused hook test: `#`-only local A/B aggregation, `@` current-only, remote same-authority aggregation, cross-authority
  pruning, disabled does not subscribe.
- pure function test: current workspace first, other workspaces by recent update, workspace label/keywords.
- pure/provider test: empty query takes the latest 20 per `workspaceKey`; a query matches the full history first then takes 20 each;
  `@` does not apply the cross-workspace cap.
- This round adds no provider replay E2E: the candidate scope is a renderer low-frequency index combination, and canonical and the formal E2E already cover it;
  the case catalog / coverage matrix registers focused coverage, and does not pass off as cross-Host context transfer.
