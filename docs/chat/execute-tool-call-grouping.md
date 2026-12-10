> Retired: the conversation tool-grouping capability has been removed. For current behavior see [Tool Display Rendering](../ui/tool-display-rendering.md). The design history below is kept only.

# Execute tool grouping

## Release status

The feature is currently on by default in user settings. "Group terminal commands" in Settings persists as the app-level
`toolGroupingTerminalEnabled`; when missing, `ENABLE_TERMINAL_TOOL_CALL_GROUPING=true` is the fallback. When off, non-read-only
Shell keeps its original standalone tool rows, and classification, command, output/error, protocol, and session persistence are all unchanged.

## Feature Summary

| Field                 | Value                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| Change                | Group consecutive non-read-only Shell, and have the `Execute` parent use visible stage boundaries and a scrolling command summary                           |
| User-visible surfaces | desktop `desktop-continuous`, plain Web, and the mobile `/remote` `web-remote-replayable` conversation work items |
| Existing behavior     | read-only Shell goes into `Explore`; other consecutive Shell groups into `Execute`                                             |
| State owner           | the CLI v4 projection holds the raw `ToolCallRow`; the renderer derives grouping, summaries, and parent state                            |
| Out of scope          | no changes to protocol, tool execution, permission, session persistence, snapshot, relay/main, or runtime                      |

## Clarification Log

| Round | Question         | User answer                                | Boundary fixed                                                                                    | Follow-up needed |
| ----- | ---------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------- |
| 1     | first-version scope       | change the first version first                               | group only consecutive Shell not absorbed by Explore; no Write/Edit/ApplyPatch                                 | no               |
| 1     | parent-child summary     | the parent owns overall progress and statistics, children keep per-command summaries | while running the parent shows the latest command; after finishing it shows the command count and failed/stopped counts                                           | no               |
| 1     | parent terminal state         | follow Explore                               | the parent is a UI container; a child failure does not mark the parent failed                                                       | no               |
| 2     | parent running state and summary | use Explore's stage-boundary judgment, while also needing scrolling  | stay in_progress at the visible tail of the running segment; scroll the latest command while running, converge to final statistics immediately at stage end | no               |

## Boundary Decisions

| Boundary   | Decision                                                                                                                                                                                              | Includes                                            | Excludes / prunes                                                  | Source                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------- |
| Classification       | `identity.family === "shell"` and `isExploreToolCall(...) === false`                                                                                                                                   | non-read-only Bash/Shell/execute commands, or ones missing the read-only whitelist   | Read/Search/Explore, Write/Edit, Agent, Todo, blocking interaction | user + current code           |
| Continuity     | group only consecutive Execute in the row sequence currently visible to the user                                                                                                                                                           | hidden non-first reasoning may be spanned                       | visible reasoning, Explore, text, and other tools all truncate                      | existing Explore contract     |
| State       | parent is `in_progress` while Execute is at the visible tail of the running work segment; completed/stopped after a visible boundary or the segment terminal state                                                                                     | model gaps after all children complete                       | child lifecycles no longer decide the parent running; errors do not bubble failed              | user + Explore stage contract |
| Summary       | vertically scroll the full `Running <command>` during the running stage; style aligned with Explore, the action word uses `text-foreground-subtle`, the command uses `text-foreground-subtlest`; a fixed `·` shows between `Execute` and the summary; statistics show immediately at stage end | `Execute · Running <command>`, `Execute · N 个命令` | stdout/stderr and concrete errors stay only in children; no replaying old commands at the terminal state         | user                          |
| Permission | the permission dialog keeps rendering a single Execute                                                                                                                                                                | conversation work item grouping                         | approval identities are not grouped                                                     | architecture invariant        |
| Group title   | the parent group uses the cross-platform category name `Terminal` / `终端`                                                                                                                                                            | PowerShell, cmd.exe, Git Bash, WSL, Unix shell      | does not refer to the Windows Terminal app; the single-Execute child tool copy is unchanged          | user                          |

## State And Event Flow

```text
ToolCallRow(shell)
        |
        +-- nonterminal + command absent --> defer render
        |
        `-- command classifiable
                 |
                 +-- readonly/explore --> Explore group
                 |
                 `-- other shell ------> Execute group
                                                |
                                  append while next visible row
                                  is also Execute-compatible

Execute parent status
        |
        +-- visible group tail + segment running ------> in_progress
        +-- visible boundary / segment terminal
        |       `-- any cancelled ---------------------> stopped
        `----------------------------------------------> completed
```

The `Execute` parent node is not a protocol tool call and corresponds to no single tool execution. Its key and synthesized tool id anchor the first child
`ToolCallRow`; streaming appends only update children, avoiding component rebuilds and expansion-state loss.

## Summary Contract

### Parent

| State                  | Primary summary                                                                  | Status |
| ---------------------- | -------------------------------------------------------------------------------- | ------ |
| running                | `Running <command>`; when all children are terminal, fall back to the latest command, and vertically scroll the full action summary | 执行中 (running) |
| completed, all success | `N 个命令` (N commands)                                                                       | 已完成 (completed) |
| completed, failures    | `N 个命令，M 个失败` (N commands, M failed)                                                             | 已完成 (completed) |
| stopped                | `N 个命令，K 个已停止` (N commands, K stopped), while keeping the failure count                                         | 已停止 (stopped) |

The parent never shows stdout, stderr, or concrete errors. Failure details stay on the corresponding child tool card, avoiding duplicate parent-child failure states.

### Child

Children keep using `ExecuteToolCallBlock`: collapsed shows the execution action and command; expanded shows `$ command`.
When the parent group is expanded mid-run, the parent summary shows only `Terminal · N commands`; the current command is expressed by the child tool summary below,
plus its result or error; a terminal state with no output shows the existing "no output" copy.

## Pruning Decisions

| Decision ID | Pruned combinations                   | Guard/invariant                                              | Representative coverage      |
| ----------- | ------------------------------------- | ------------------------------------------------------------ | ---------------------------- |
| ETG-P01     | full permutation of Bash/execute/shell tool names       | `resolveToolCallIdentity` already unified into the Shell family              | family representative unit tests              |
| ETG-P02     | Write/Edit/ApplyPatch mixed with Execute | file-writes go into their own Changes group, keeping the original file summary and undo semantics | boundary unit tests                     |
| ETG-P03     | full permutation of theme/locale/OS/workspace types  | shared renderer + i18n; never reads platform or workspace state              | zh/en copy and focused UI tests |
| ETG-P04     | continuous/replayable physical-network permutations    | grouping only consumes final UI rows, never modifies transport                     | renderer unit + existing STIP03  |
| ETG-P05     | permission/approval combinations              | PermissionDialog does not go through the conversation grouping builder              | existing permission tests        |

## Accepted Cases

| Case ID | Setup                                             | Action                              | Assertions                                                                 | Evidence layers           | E2E status   |
| ------- | ------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------- | ------------------------- | ------------ |
| ETG01   | a single non-read-only Shell                                  | build work items                     | keep the original Shell tool row, never create a single-child parent group                                 | UI unit                   | covered-unit |
| ETG02   | at least two consecutive non-read-only Shell                          | stream-append rows                       | after the second arrives, generate the parent group with the same parent key/tool id and unchanged children order            | UI unit                   | covered-unit |
| ETG03   | Explore/text/visible reasoning on both sides of Execute      | build work items                     | split into multiple groups, never crossing visible boundaries                                                   | UI unit                   | covered-unit |
| ETG04   | only hidden non-first reasoning on both sides of Execute            | turn off reasoning                      | merge; split when reasoning is on                                                | UI unit                   | covered-unit |
| ETG05   | the Shell command has not arrived yet                            | build first, then fill in readonly/other command | hidden in the first frame; afterwards only one of Explore or Execute appears                           | UI unit                   | covered-unit |
| ETG06   | Execute is the real visible tail of the running segment         | children all complete or more commands append | the parent stays in_progress; newly added command summaries scroll vertically                            | UI + renderer unit        | covered-unit |
| ETG07   | Execute expanded                                      | render the parent group                            | children keep showing command, output/error                                         | renderer unit             | covered-unit |
| ETG08   | desktop/replayable recovery yields the same final rows          | build work items                     | grouping results agree, no new recovery state                                               | shared renderer invariant | partial      |
| ETG09   | a visible non-Execute row appears after Execute, or the segment is terminal | build work items                     | parent completed/stopped; a running child still shows only in details; aggregated statistics show immediately at the terminal state | UI + renderer unit        | covered-unit |

## E2E Handoff Notes

- The first version centers on deterministic row-to-render-item and the renderer summary, using focused unit tests.
- If promoted to formal E2E, the controlled-stream fixture should send two non-read-only Bash in sequence with visible/hidden
  reasoning inserted between them, asserting the parent group identity, summary, and the two commands after expansion.
- Mobile `/remote` must not borrow the desktop fixture as replayable proof; follow STIP03's final-row recovery contract.
