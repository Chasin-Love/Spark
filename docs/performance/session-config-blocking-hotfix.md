# 3.12.2 Chat Config Wait Isolation

Baseline: `origin/hotfix/3.12.2`, `5f7d77dac3`. This record describes only this fix; below are the on-site results on macOS arm64 on 2026-09-14.

## Feature Summary

| Item | Decision |
| --- | --- |
| Intent / capability | Chat creation and cold restore do not depend on optional remote config; the OffPeak tool is admitted at actual call time |
| Layer / mode | validation, recovery, runtime defaults; implementation-handoff |
| Primary seeds | createForgeAgentService、getModelContextBudgetStrategy、AgentRuntime、getAutoCompactThreshold |
| Not included | draft duplicate creation, MCP startup, the config network failure itself, page gray release, quota/billing algorithm |

## UI Surface Matrix

| Scenario / UI | Local state / command | Shared owner | Behavior / boundary |
| --- | --- | --- | --- |
| Cold draft / Composer | Renderer draft → V4 createSession | Host capability → CLI Runtime | Tools registered locally; config pending does not block sending |
| Existing session / Composer | sendText | Same CLI Runtime | No new budget read; FIFO unchanged |
| Sidebar cold restore | subscribe → resumePersistedSession | workspace capability → createRecord | Keeps the original workspace policy channel, restores history and tools |
| Off-peak create tool | approval → OffPeakCreate | Host handler → OffPeakTaskService | Validates gray release/plan/model at call time, only then takes a number/writes to DB |
| Off-peak query tool | OffPeakList | Host local task repo | workspaceKey isolation; no new remote query |
| Phone / remote workspace | trusted attachment → preferences | Existing shared-host/remote bridge | Same fixed budget; remote still does not register the off-peak tool |
| Off-peak page | Original store / form | Original subscription + task service | Page gray release and admission rules unchanged |

## Shared And Divergent Behavior

Both Host resolvers return the same shared budget constant directly; the CLI normalizes legacy input at the Runtime and protocol materialization boundary.
Tool registration only says this machine can take the call, and create admission says whether the account can take a number right now. Page visibility is independent and is not opened up by registration.

## Relationships / Owners / Invariants

| Rank | Relationship | owner / sink / proof |
| --- | --- | --- |
| must-inspect | workspace sync and legacy/V4 creation → tool registration | Host local capability; policy tests and SCB01/02 |
| must-inspect | OffPeakCreate → validation → createTask | Host handler; SCB03 createTask=0 when rejected, existing allowed path |
| must-inspect | Runtime budget → compact / per-step output cap / sub Agent | Core unified preflight; SCB04 / OTB / subagent unit tests |
| invariant-only | trusted clientMode, workspaceIdentity, owner/FIFO | Original attachment/CLI authority, no queue or Host created |
| invariant-only | client-config success cache/force refresh/other consumers | Original provider owner; no cache, timer or background refresh added |

No new database/Settings persistence; the compatibility protocol still accepts legacy, and the new Runtime does not adopt the old algorithm.

## Codegraph / Graph Drift / Delta

The new worktree has no `.codegraph`, so by convention no index is built; depth-2 checks of the
Host → config / CLI → Runtime → compact, output cap paths were done by exact function/call-site search. No codegraph scan is claimed.
The graph lacks the constraint that chat startup must not wait on these two kinds of config, and the user-confirmed invariant was added to the conversation-runtime and off-peak-model-execution
nodes. Other nodes/edges and the persistence structure are unchanged.

## Planning Handoff

User final confirmation: local tools are always registered, gray release is checked only at actual creation; the budget is fixed preflight-v1, and the remote fallback is canceled.
The setup/action/assertion and evidence layers of SCB01–05 were written into the case catalog and coverage matrix first.
Network delay parameters are not fully permuted: the pending barrier represents the worst wait; config rejection is represented by Host unit tests; hot upgrade of old processes is pruned.
No open product items. The new E2E is still in manual-review/pending, and is not marked as manually reviewed or Docker admitted.

## Validation

### Run Chain and Timing

```text
Enter -> Host local capability + fixed budget -> CLI admit -> page binding/user message -> provider HTTP
               client/configs always pending, not part of the waits above
OffPeakCreate -> existing approval -> Host gray release/plan/model -> createTask -> take number/write to DB
```

Same isolated config gateway, same fixture; baseline temporarily restores the baseline production source and rebuilds the tests, then restores all fixes.
The following are single samples (milliseconds), not online percentiles. The HTTP point is the time the local provider proxy received the request,
the admit point takes the CLI `v4 prompt admitted` log; page binding and user message visibility are recorded by the DOM observer.

| Scenario | CLI admit | Page binding | User message visible | HTTP request |
| --- | ---: | ---: | ---: | ---: |
| Baseline cold draft | 39444 | 39486 | 40081 | 40091 |
| Fixed cold draft | 591 | 613 | 1259 | 3373 |
| Fixed existing session continue | 16 | 0 | 115 | 36 |
| Fixed send after restart cold restore | 45 | 0 | 113 | 1476 |

A page binding of 0 on the continue/restore rows means the session was already open before Enter. The baseline had 8 config requests and 0 responses,
and failed at the final send because the tool list had no OffPeakCreate; the fixed three stages had 6/6/10 requests respectively, always 0 responses.
The raw evidence is in the workspace `packages/desktop/.e2e-artifacts/scb-baseline/` and `scb-final/`,
each `timing-reviewed.json` keeps the associated session id and raw timestamps, and runtime-logs keeps the admit logs.

The new case further requires Enter to HTTP to be less than the existing single config timeout of 15 seconds, and it cannot pass by "finally succeeding after the timeout".
The independent re-run `scb-guard-isolated/` passed, with cold/continue/restore HTTP at 2743/87/2118 ms, and the config still without a response.

### Automation Results

- Targeted service/Host 4 files 91 items, Core 6 files 59 items, conversation protocol 2 files 90 items pass.
- shared-host attachment, remote workspace bridge, connection scope 3 files 38 items pass.
- Off-peak tool bridge, real temporary database/simulated gateway integration, task service 3 files 29 items pass.
- Desktop actual Electron E2E: config wait isolation, model-output-token-budget, model-output-token-preflight
  three specs pass; the Compact 94K threshold, 21K reserve, summary 20K and per-request limit all go through the real Runtime/HTTP.
- root `pnpm typecheck`, Desktop `typecheck:e2e`, Core typecheck pass; root lint 0 errors,
  independent lint of Core/bootstrap/contracts 0 errors; architecture check 0 new issues.
- `SPARK_AFFECTED_TEST_BASE=origin/hotfix/3.12.2 pnpm verify:pre-push` passes:
  it ran lint, architecture, changed unit tests and related unit tests by the real diff from the baseline `5f7d77dac3` to the implementation commit,
  not a skipped result under an uncommitted diff. Finally only this doc record and the D49 doc format were added, and production code and tests were not changed again.
- fixture metadata check passes. The new case stays in manual-review/pending, and manual review or Docker admission is not claimed.

### Failed Items and Boundaries

- Bootstrap protocol tests 109/111 pass, and the two failures reproduce on the original baseline: remote Cron denylist,
  the array/object contract of Account Config providers. These behaviors were not modified along the way.
- The 9 errors of the global conversation coverage audit are the same on the original baseline: I74/I75 references, four statistics, three stale generated docs.
  The graph YAML parses and has no duplicate ids; the four dangling edges are the same on the original baseline, and this change only adds the invariants of two nodes.
- The additional `conversation-session-offpeak-create` E2E failed in beforeSession because the existing mock config code reads the existing array-form providers
  as an object, reporting missing `account:zai-offpeak-idle-plan.api`, and did not enter the test body,
  not counted as a pass. The normal take-number/write-to-DB path is verified by the service integration tests.
- One additional config E2E captured Host `runtime is not running` during a model switch, with no user message submitted;
  the log is saved in `scb-final-guard/`. This change did not handle the model switch/duplicate draft race; the independent re-run passed,
  and this failure is not explained as a config wait, nor is the race claimed fixed by the re-run.
- The phone chain was verified this time to the protocol and service layers of shared-host/remote bridge, and no real-device phone, SSH/WSL/Docker
  full GUI was run; Windows/Linux Desktop was not run. continuous/replayable, owner and identity code are unchanged.
- The CLI top-level lint wrapper lacks a usable turbo config; the per-package lint above is the actual execution result.
- The config network/MCP startup root cause was not modified, and no cache or background refresh was added; old running processes still use their own algorithm before upgrade.
