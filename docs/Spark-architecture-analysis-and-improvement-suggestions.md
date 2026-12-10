# Spark Architecture Analysis and Improvement Suggestions

> **Status: historical audit from 2026-06-10.** After the V4 vertical slice and the window-scoped Local/Remote Host
> refactor, the size figures, paths, multi-window statements and old-protocol statements in this document no
> longer describe the current state. For the current architecture, read
> `docs/architecture/forge-code-architecture-overview.md`.

> Scope: the Spark monorepo (v2.15.1, pnpm workspace), including the nested standalone monorepo `apps/spark-cli` (Spark Agent, v0.14.1). Data comes from actual file counts in the repository and from checking the documentation. Date: 2026-06-10.

## Part 1: Overall architecture

### 1.1 Layers

```
shared <- rpc <- services <- client <- server
                   ^          ^
                   ui    desktop / web
```

| Package | Role | TS source lines |
|---|---|---|
| @spark/rpc | VS Code style 7-layer IPC framework, transport independent, type safe | 4,934 |
| @spark/shared | Shared types + zod schemas + the Spark Protocol contract | 20,531 |
| @spark/services | 35 business domain services (agent/session/git/bots/oauth...) | 96,506 |
| @spark/client | RPC bridge (MessagePort / WebSocket to service proxy) | 945 |
| @spark/server | Backend entry (Hono HTTP/WS, stdio, Remote SSH) | 11,923 |
| @spark/ui | Platform independent React 19 component library (shared by desktop and phone) | 267,181 |
| @spark/web | Vite SPA (web client + phone remote control /remote, /remote/v3) | 6,917 |
| @spark/desktop | Electron 41 desktop app (main/host/preload/renderer) | 39,161 |
| apps/spark-cli | Nested monorepo, Spark Agent / app-server, 14 sub-packages | 181,683 |

The whole repository has about **630,000 lines** of TypeScript, and ui is about 57% of it.

### 1.2 Process model and communication

- The **Main process** only schedules: window lifecycle, native dialogs, process forks, broadcast relay, and web remote control relay management.

- **Host Process (historical wording)**: the 2026-06-10 audit summarized the desktop process model as "one Host for the App". That statement is
  outdated. Today there is one Local Host per BrowserWindow. Several local workspaces in the same window share that
  Host by workspaceKey. Remote workspaces are served by a Remote Host scoped to the window and target.

- **App <-> Agent**: through the `forge app-server --stdio` child process. stdio NDJSON carries the Spark Protocol (JSON-RPC style envelope, a single version number, no capabilities handshake).

- All transports converge on the `IMessagePassingProtocol` abstraction in `@spark/rpc`: desktop MessagePort, Web WebSocket, and remote SSH stdio-socket.

### 1.3 Key design decisions

- **The server is the single source of truth for state**: sessions, messages and the model catalog all belong to the agent server. The UI only holds purely visual state.

- **Event sequence recovery**: a session keeps a monotonic `eventSeq`. Desktop "continuous" is a direct live stream. Phone remote "replayable" fills gaps with a snapshot + afterSeq replay. The two paths are strictly separated in meaning.

- **Web remote control shared-host attachment**: the phone side does not start its own host or Agent runtime. The desktop main process creates a new MessagePort attachment for the bridge and attaches it to the existing host. The external relay passes data through and does not parse business content.

- **Provider Registry Hot Sync**: the host side is the only source of configuration. Revision + full snapshot hot-updates the agent, and secrets become a non-echoable apiKeyRef.

- **Formal verification**: formal-proof uses TLA+ and a bounded TS checker to verify provider runtime invariants. This is a rare, high quality investment.

### 1.4 Positive signs

- `any` is used very little (6 places in non-test business package code in total). Type discipline is good.

- All 8 key files referenced by `docs/architecture/message-flow.md` really exist, and the paths are accurate.

- The Chinese and English i18n keys are fully aligned (2,741 keys each).

- Engineering is complete: tsc -b incremental project references, oxlint/oxfmt, vitest, wdio E2E (including containerized), knip, husky pre-push.

## Part 2: Problems and suggestions (by priority)

### P0: handle soon

**1. dependency-graph.mmd is badly out of date**
It still refers to deleted old protocol files and does not include newer modules such as forge-protocol / forge-agent / webRemoteControl.
Suggestion: regenerate it and add a CI check so it does not rot again.

**2. The max-lines:400 rule is bypassed by 162 production files**
desktop main/host, most services, and ui hooks/lib/store commonly use `disable max-lines`, so the rule is useless in practice.
Suggestion: either raise the threshold by layer (for example 800/1000) and clean up the disables, or put a gate on new disables.

**3. botsService.ts is a single 7,015-line file**
It is the largest production file in the repository (`packages/services/src/bots/botsService.ts`). The telegram/weixin/feishu provider logic is too concentrated.
Suggestion: split by provider plus a shared orchestration layer.

### P1: architecture debt, schedule it

**4. packages/shared has turned into a grab bag**
The documentation says "zero dependencies, types only". In reality it depends on zod, `index.ts` has 63 `export *`, 58 files contain runtime logic, and 2,530 lines of protocol schema are embedded.
Suggestion: split out `@spark/protocol` (the protocol contract) and `@spark/shared-runtime`, and restore shared as types only. At the very least, update the architecture document first so it matches reality.

**5. desktop/src/main is too heavy (about 18,000 lines / 70+ files)**
Seven web remote control files (manager, transport, relay auth, attachment, reconnect, feature gate, status events) are mixed into the main directory.
Suggestion: extract them into a separate submodule or package so main returns to being "pure scheduling".

**6. Two parallel names: task vs session**
The protocol layer is already unified on session, but the product layer still keeps taskId in many places (`forgeTaskServiceAdapter.ts` 4,113 lines, `taskIndexRepo.ts` 2,364 lines, and so on). During the migration the double primary key meaning adds mental load.
Suggestion: set a clear deprecation path and a completion date.

**7. Several logger implementations side by side**
client, desktop main, ui, services serviceLogger and forge-cli contracts make at least 5 sets, plus the loggers each service builds on its own. Log format, level and persistence are hard to unify across layers.
Suggestion: extract one logging facade and let each side only provide a sink adapter.

**8. packages/ui is bloated and mixes in vendored third-party components**
267,000 lines / 1,102 files. `components/ui` (shadcn) and `components/ai-elements` are ignored by both oxlint and knip, so they are neither linted nor audited for dead code.
Suggestion: move the third-party components into a separate `ui-primitives` package or make them npm dependencies, so the business component library can be audited again.

### P2: cleanup

**9. Ghost directories of a deleted runtime**
Only dist/ and tsbuildinfo are left, with no package.json and no source. They should be deleted.

**10. Old protocol references left in the docs**
The old protocol runtime is deleted from the code, so the related documents need to be checked and cleaned up or marked deprecated.

**11. formal-proof is not in the CI chain**
It has no package.json and is not in the root typecheck/build list, so the formal verification is easy to forget to run. Suggestion: add a package.json and a separate CI job.

**12. i18n locale files have 3,000+ lines each**
en-US.ts / zh-CN.ts keep growing. Suggestion: split by namespace (locales/en/settings.ts and so on).

## Part 3: Summary

Spark's core architecture (layered dependencies, the RPC abstraction, a single source of truth for the protocol, isolation of the continuous and replayable paths, formal verification) is of high design quality, and the documentation matches the main code paths well. The main risks fall into three groups: **runaway size** (shared/ui/desktop-main/very large service files), **decay of governance tools** (stale dependency graph, lint rules bypassed in bulk), and **migration leftovers** (old protocol traces, the task/session double naming). Suggestion: first make the governance tools effective again (P0), then pay off the architecture debt in stages (P1).

# Second part (deep dive): why bugs are so frequent, root cause analysis

> This part analyzes the root causes of "frequent bugs seriously slow down development". All data comes from git history statistics and evidence in the code (2026-06-10). The key conclusions were checked a second time by hand.

## 1. Hard data: how serious is the bug problem

| Metric | Value | Meaning |
|---|---|---|
| Non-merge commits in the last 90 days | 4,044 | - |
| Of these, fix commits | **2,236 (55%)** | More than half of the work is fixing bugs |
| feat commits | 609 | **fix : feat is about 3.7 : 1** |
| revert | 28 | The fixes themselves are being overturned |
| Comments about "fix / root cause / race" in code | 1,376 | Each one is the gravestone of a bug |

The **"fixing again and again" pattern is very clear** (number of times the same file was fixed 2 or more times within 7 days):

| Count | File |
|---|---|
| 90 | ui/WorkspaceGroupedTasksSection.tsx |
| 82 | ui/ChatInputToolbar.tsx |
| 79 | ui/ChatView.tsx |
| 70 | services/spark-agent/forgeTaskServiceAdapter.ts |
| 58 | ui/settings/model-provider-section/StatusCards.tsx |
| 57 | ui/chat-input-toolbar/modelSelection.ts |
| 52 | ui/hooks/useTaskRestore.ts |
| 50 | ui/hooks/taskStreamEventHandlers.ts |

Almost 100% of the fixes in the hot files get fixed again within 7 days. **The fixes are patches that do not reach the root cause, and the same kind of bug keeps coming back.** By package, file touches by fixes are ui (5,732) >> services (2,360) >> desktop (728) >> forge-cli (717). The bugs gather around state synchronization in "chat / task / model selection".

## 2. Root cause 1: state has many copies, and "single source of truth" exists only in the documents (where bugs are born)

The protocol document says the server is the single source of truth for session state, but in the implementation the same state has many physical copies:

- **Model selection has at least 6 sources for one piece of state**: when restoring a task, `useTaskRestore.ts:670-696` has to reconcile in turn the runtime bucket -> task meta -> workspace bucket -> task level config -> workspace level config -> localStorage preference, plus `getModelProviderSnapshot()`. **69 files** across the repository hold `selectedProvider/selectedModel`.

- **Task list has 4 parallel structures**: `taskListCache`, `optimisticTaskListByTaskId`, `taskMetaByEntityKey`, `remoteTimeline/pinnedTaskStore`, joined by hand during restore. There are 29 store files under ui/store.

- **Copy drift is held back by "reverse overwrite patches"**: patch functions like `preserveModelCurrentValueFromPreviousConfig` are called in 5 places. `modelStateUpdateGuard.ts:36-52` decides "is this my own echo" by normalizing the model id string. If the normalization rules are inconsistent, it judges wrongly.

**Consequence**: every new field or source has to be synchronized by hand across N copies, and missing one place is one bug. This is why modelSelection, StatusCards and useTaskRestore are fixed again and again.

## 3. Root cause 2: the event stream state machine is implicit (a breeding ground for race bugs)

- **Two event buses + hand written translation**: `forgeSessionProjection.ts:608-739` translates low level protocol events into 27 UI events. `taskStreamEventHandlers.ts` handles them in one huge switch. **The whole file has no state enum, no transition table and no reducer.** State transitions rely on 36 string `status ===` comparisons scattered across the cases.

- **Closure variables used as a state machine** (verified): `taskStreamEventHandlers.ts:511-595` uses the closure variable `degradedMirrorRunId` to keep the degraded state across cases. Near line 541, a case runs `void (async () => {...})()` that fetches a snapshot fire-and-forget, with no lock and no cancel, so during a gap it can run several times at once. The 3 Bugfix comments around it all describe the same disease: "the mirror cursor was not cleared, so seq=1 of a new run was dropped as an old message", and "a non-owner batch was wrongly judged as a stream gap".

- **Out of order / duplicate / lost handling is not central**: chunk de-duplication uses an O(n^2) string prefix heuristic (`trimChunkOverlap`), "skip the snapshot on a small gap" is an implicit timing assumption, and the watermark alignment logic is written twice at two call sites.

**Consequence**: for every new event type, a developer has to add de-dup / anti-stale / anti-echo logic by hand in several cases, and by probability some are missed.

## 4. Root cause 3: race protection is manual, scattered and has no cleanup

| Pattern | Count (ui package) | Risk |
|---|---|---|
| Manual cancel flags `let cancelled` / `isMounted` | 64 places / 21 files | A missed one means a stale write |
| Fire-and-forget async IIFE inside effects/handlers | 33 | No cancel, no serialization |
| setTimeout vs clearTimeout | 70 vs 21 | Many timers have no cleanup |
| useRef mirrored state hack | 125 | Bypasses the React data flow |
| Anti-loop / anti-reentry boolean flags | 109 | Re-entry breaks invariants |

- The hooks directory has 77 files with **25,000 lines**. The largest single hooks are `useForgeChatSendPrompt.ts` at 1,892 lines and `useTaskRestore.ts` at 1,753 lines.

- **42 dependencies**: the event subscription effect in `useTaskStreamEvents.ts:624-666` has 42 dependencies. When any setter reference changes, the whole stream subscription is torn down and rebuilt, and events are lost in between. Then seq guards are added to cover it, **forming a vicious circle: "re-subscribe loses events -> add stale guards -> more complexity -> more bugs"**.

## 5. Root cause 4: the quality gates are hollow (the direct reason bugs escape freely, verified one by one)

This is the most important finding, and the one that can be fixed right away:

1. **All CI test jobs are disabled**: in `.gitlab/ci/20-test.yml` the rules of `test:quality:windows` (lint + typecheck) and `test:fe:windows` (unit test) are both **`when: never`**. So the **MR pipeline runs no lint / typecheck / unit tests automatically**.

2. **e2e is not in CI at all**: grepping "e2e" in `.gitlab/ci/` gives zero hits. The e2e suite itself has only 4 cases (smoke, container-boot, provider, e2ecase-regression), and the core chat/task/model settings scenarios have none.

3. **The only defense is the local pre-push hook**, which can be bypassed with `--no-verify`, and it only runs lint + unit, not typecheck.

4. **The bug hot spots are exactly the test blind spots**: ui has 316 test files, but the strategy is "extract pure functions and test those". `ChatView.tsx` (1,492 lines) has no render test, `taskStreamEventHandlers.ts` (1,373 lines) has no direct unit test, and the **11 source files of `services/src/spark-agent/`** have zero coverage on the main path (only 1 test for the legacy compatibility path).

5. **There are no protocol contract tests**: the app side and the agent side each test on their own. There is no "the same NDJSON sample checked both ways", and no "same input, same final state" comparison test for continuous and replayable. Yet these two paths are the most complex part of the architecture.

**Conclusion: the number of unit tests (691 in the repository) is not small, but the interception chain is broken. Pure functions are tested well, the integration layer and the protocol boundary are naked, and CI does not enforce anything.**

## 6. Root cause 5: swallowed errors + a fallback culture turn bugs into "torn state" (why bugs are hard to locate)

- Production code has about **720 catch blocks**, and the main pattern is "warn + return a default value". The most dangerous swallow points (located):

    - `forgeTaskServiceAdapter.ts:958-998`: if syncing the task index fails on `task_complete`/`task_error`, it only warns and returns. **Memory is updated, the sqlite index is not, so the task list keeps showing "running" for a long time.**

    - `forgeTaskServiceAdapter.ts:752`: `getTaskMeta().catch(() => null)` disguises a real DB error as "no old data", which triggers a chain of legacy fallbacks.

    - `useForgeConfig.ts:1227/1293`: when reading the config fails it silently falls back to the default, so what the user sees is not the real config.

- **80+ "fallback" comments**, and most of them say "Bugfix: ... fallback". Each fallback is a patch for an earlier bug, hides the root cause and creates new inconsistency downstream.

- **Protocol return values are broadly not validated** (verified): the `resultSchema` in `forgeProtocolClient.ts` is an optional parameter, and **36 `request()` calls in `forgeAgentService.ts` do not pass it**, so the JSON from the agent is used as strong types directly. `taskIndexRepo.ts` also has 9 `as unknown as` casts that force sqlite rows into domain objects.

**Consequence**: when a bug happens there is no error and nothing is thrown upward. It turns into "the list state is wrong / the model shown is wrong / the config seems lost", which are hard to reproduce and very costly to locate. This is the direct feeling behind "bugs greatly slow down development".

## 7. Root cause chain and action plan

**Root cause chain**: hollow CI gates (bugs enter the main branch freely) -> many state copies + an implicit state machine (bugs are easy to create) -> swallowing + fallbacks (bugs do not show their root cause and become torn state) -> only patch style fixes (the same file is fixed again within 7 days) -> **55% of the work is eaten by bugs**.

### Action plan: a one week sprint (AI assisted, aggressive version)

**Overall principle**: with AI agents deeply involved, the traditional "quarterly debt paydown" can be compressed into a one week sprint. AI does bulk code generation, test writing, full scan and classification, and mechanical refactoring. People only do two things: **architecture judgment and review/merge**. Several tracks run in parallel on separate branches. There is only one key ordering rule: **build the test safety net first, then cut into the architecture**.

**Day 1 morning: restore the gates (1 line of config + half a day of checking)**

- Change `when: never` to `on_success` for MR triggers in the two jobs of `20-test.yml`, so the merge hard gate takes effect immediately. Add typecheck to pre-push.

- Freeze non-essential feature merges this week, and the whole team enters the sprint window.

**Day 1 afternoon to Day 2: protocol boundary and swallow points (AI bulk work, human spot checks)**

- Make `resultSchema` of `forgeProtocolClient` required. AI generates and binds schemas in bulk for the 36 `request()` calls. Replace all 9 `as unknown as` in `taskIndexRepo.ts` with zod parse.

- AI scans all 720 catch blocks and 80 "fallback" comments, and automatically sorts them into three groups, "should report / should delete / reasonable to keep", and produces a list. The 5 dangerous swallow points are changed that same day to "retry + an observable error state (task index stale flag + UI hint)".

**Day 2 to Day 4: test safety net sprint (several AI agents generate in parallel, humans review assertions)**

- Four test suites land in parallel: (1) adapter tests for `services/src/spark-agent/` (coverage is 0 now); (2) behavior tests for the main path and error path of ChatView / taskStreamEventHandlers / ModelProviderSection; (3) two-way contract tests for forge-protocol (feed the same NDJSON sample to the app side and the agent side and assert the parsing is the same); (4) "same input, same final state" comparison tests for continuous vs replayable.

- The key discipline for AI generated tests: **humans review whether the assertions would really fail** (mutation spot checks), to stop "green but useless" tests.

- This layer is the safety net for the architecture cuts from Day 3 on, so it has the highest priority.

**Day 3 to Day 5: race convergence (AI drafts, a senior engineer controls it; the only part that needs architecture judgment)**

- Split `useTaskStreamEvents` (42 dependencies) and `useTaskRestore` (35 dependencies): change store actions to stable references via `getState()`, and bring the stream subscription effect down to 3 dependencies or fewer, which removes "re-subscribe loses events".

- Introduce a central ordered event queue in `taskStreamEventHandlers`: all stream events are sorted by (runId, opSeq) and delivered by a single consumer, de-dup / gap / watermark alignment move into the queue layer, and the 27 cases drop their own defensive patches.

- Define an explicit state machine for the task lifecycle (enum + transition table), replacing closure boolean flags such as `degradedMirrorRunId` and the 36 string status comparisons.

**Day 5 to Day 7: state convergence and splitting (mechanical refactoring by AI under the protection of the safety net)**

- Split `forgeTaskServiceAdapter` (4,113 lines / 50 functions / 15 Maps): split it by responsibility into independent modules, where each module owns the whole lifecycle of its own cache (missed dispose is removed with it).

- First campaign of state copy convergence: reduce the 6 model selection sources to one projection (`forgeSessionProjection` as the only entry) and delete the reverse overwrite patch `preserveModelCurrentValueFromPreviousConfig`. Merge the 4 parallel task list structures into 1 + an optimistic flag.

**Day 7: acceptance and regression**

- Run all unit + contract + dual path comparison + e2e smoke tests. Do one manual regression round each on desktop continuous and phone replayable.

- All unfinished items are written to the backlog explicitly. No "silent postponing" is allowed.

**Risk control**

- Each track has its own branch, and the CI gate restored on Day 1 protects every merge. Architecture changes (Day 3 to 7) may only merge after the matching test suite (Day 2 to 4) has merged.

- Each MR produced by AI stays small (a single responsibility), because human review time is the real bottleneck. Follow a rhythm of "merge N small MRs a day", not one giant MR at the weekend.

- If the safety net is not up to standard on Day 4, the state convergence of Day 5 to 7 is reduced to splitting the adapter only (mechanical refactoring, low risk) and the single projection moves to the next sprint. Better to cut scope than to cut without a net.

### Suggested metrics

Track the effect of the cleanup weekly with three metrics: the **share of fix commits** (now 55%), the **number of repeat fixes of the same file within 7 days** (hot spots are now 50 to 90 per 90 days), and the **number of new "fallback" comments** (existing stock 80+). Review at week 2 and week 4 after the sprint to check whether the fix share is on a downward path.

> (Note: this content was generated by AI, use it with care.)
