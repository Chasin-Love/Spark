# Conversation Session Decision Review Queue

Goal: expand the conversation-area cases that still await a product decision in a fixed order; after product confirms, write back to the catalog, the coverage matrix and E2E.

Generation command:

```bash
node scripts/audit-conversation-session-case-coverage.mjs --check --review-queue-md
```

## Current status

| Metric | Current value |
| --- | ---: |
| Total product cases | 232 |
| Covered | 126 |
| Awaiting product decision / automation | 36 |
| Total protocol questions | 36 |
| Protocol questions unanswered | 36 |
| Ready case | 0 |
| Blocked case | 36 |
| Next review batch | N01, N02, N03 |
| Current output scope | All cases awaiting product decision |
| Current output cases | 36 |

## How to use

1. Review the cases in the order of this file.
2. For each `Question`, write down an explicit product conclusion.
3. Go back to the matching decision worksheet, change `产品结论` (product conclusion) from `待确认` (to be confirmed) to an explicit conclusion, and change `Status` to `answered`.
4. Update the source catalog / fault catalog / coverage matrix per the `write-back target`.
5. Once the product semantics are clear, write the matching E2E, and finally run `pnpm audit:conversation-session-coverage`.

## Review Queue

### P0-2 Model/API request faults

#### N01

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N01.1 | After 401/403, whether the final state, settings guidance, user message and queue are kept | auth error, settings entry, queue snapshot | fault N01, fault coverage N01 |

#### N02

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N02.1 | Whether a missing provider/API Key is blocked before sending or fails after sending, and whether the draft is kept | no network request, composer draft, settings entry | fault N02, fault coverage N02 |

#### N03

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N03.1 | 429 retry policy, enqueueing during retry, and the state and queue after final failure | retry count, toolbar retry, queue | fault N03, fault coverage N03 |

#### N04

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N04.1 | Whether 502/503 are distinguished, the retry policy, and whether retry/edit/fork/compact are available after failure | status code, retry, action buttons | fault N04, fault coverage N04 |

#### N06

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N06.1 | The user message, offline state and queue rules after DNS/connection/proxy/TLS failure | network error, message retention, queue | fault N06, fault coverage N06 |

#### N07

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N07.1 | The request timeout threshold, stop semantics, and whether a timeout fails automatically or retries | delay fixture, stop, timeout | fault N07, fault coverage N07 |

#### N08

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N08.1 | Whether a 200 malformed response is a protocol/provider/ignorable error, and whether to retry | malformed body, normalized error, log | fault N08, fault coverage N08 |

#### N09

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| N09.1 | The fallback copy for title/sidecar failure, whether the user sees it, and whether it affects the main turn | title fallback, warn, main turn completed | fault N09, fault coverage N09 |

### P0-3 SSE streaming faults

#### S01

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S01.1 | Whether an empty SSE disconnect retries/errors, and how the assistant placeholder, user message and queue are handled | empty SSE, retry boundary, queue | fault S01, fault coverage S01 |

#### S02

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S02.1 | Whether a disconnect after message_start produces interrupted/error/no assistant, and whether the queue drains automatically | prelude close, assistant placeholder, queue | fault S02, fault coverage S02 |

#### S03

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S03.1 | Whether the partial is kept after a stream cut following a text delta, the final state, and whether fork/edit/compact are available | partial text, failed/interrupted, buttons | fault S03, fault coverage S03 |

#### S04

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S04.1 | Whether a malformed SSE event terminates, is ignored or recovers, and the log classification | bad event, protocol log, event ordering | fault S04, fault coverage S04 |

#### S05

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S05.1 | Whether an SSE provider error event shows the original text, whether it retries, and whether it produces an error assistant | provider error frame, retry, assistant error | fault S05, fault coverage S05 |

#### S06

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S06.1 | The stream stall UI, the timeout threshold, user stop, and the automatic retry/failure policy | stalled event, toolbar state, timeout | fault S06, fault coverage S06 |

#### S07

- worksheet: `networkSse`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| S07.1 | Whether a late SSE event after stop is ignored, whether it warns, and how inputId isolation is proven | late event, activeInputId, new turn isolation | fault S07, fault coverage S07 |

### P1-1 Filesystem/storage faults

#### D01

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| D01.1 | The UI alert, in-memory state, queue and relaunch semantics after a session history write hits ENOSPC | sqliteRun fault, DB, queue, relaunch | fault D01, fault coverage D01 |

#### D02

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| D02.1 | The tool block, the assistant's follow-up, the current turn state and the retry entry after a tool fails to write a workspace file | workspace parent directory creation / non-atomic write fault, tool block, file content | fault D02, fault coverage D02 |

#### D03

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| D03.1 | The form error, input retention, config rollback and send blocking after a provider/settings save fails | settings/provider fault, form state, config file | fault D03, fault coverage D03 |

#### D04

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| D04.1 | Whether a bad DB/snapshot startup recovery skips, isolates a backup, blocks entry or shows a recovery error | corrupt DB, workspace init, restore UI | fault D04, fault coverage D04 |

#### D05

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| D05.1 | Whether a log/artifact write failure is user-visible, whether the main flow continues, and whether a truncation fallback is accepted | log fault, artifact fallback, warn | fault D05, fault coverage D05 |

### P1-2 App lifecycle/process faults

#### L01

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L01.1 | Whether the agent/SSE continues after switching to another app/minimizing, and how it catches up the stream and prompts unread on return to the foreground | background, foreground, stream, draft | fault L01, fault coverage L01 |

#### L02

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L02.1 | Whether the host/agent continues when the window is closed/hidden, how reopening the window restores, and how platform differences are handled | window close, host lifecycle, task restore | fault L02, fault coverage L02 |

#### L03

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L03.1 | After quit/relaunch, whether the running turn is interrupted/failed/notReady/replay resume, and how the queue is restored | app quit, snapshot, queue, timeline | fault L03, fault coverage L03 |

#### L04

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L04.1 | How the continuous chain, queue and activeInputId recover after a renderer reload/crash | renderer reload, store rehydrate, snapshot | fault L04, fault coverage L04 |

#### L05

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L05.1 | Whether the host is rebuilt automatically after a host process crash, and how the UI state and pending permission/queue are handled | kill host, owner lost, workspace notReady | fault L05, fault coverage L05 |

#### L06

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L06.1 | After an agent process crash/exit, the error code, automatic restart, and whether the current turn and queue are kept | kill agent, PROCESS_EXIT, queue | fault L06, fault coverage L06 |

#### L07

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L07.1 | After sleep/wake, whether to keep waiting, fail automatically, reconnect automatically or prompt manual recovery, and the timeout threshold | sleep/stall simulation, transport close | fault L07, fault coverage L07 |

#### L08

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| L08.1 | After the app quits during compacting, how the marker, pendingAction and queue are restored | compact quit, marker, pendingAction | fault L08, fault coverage L08 |

### P2-1 Workspace / Tool external changes

#### W01

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| W01.1 | After a workspace goes missing, whether input, history, file tree and tool calls are read-only/locked/allowed to fail | workspace missing, composer, file tree | fault W01, fault coverage W01 |

#### W02

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| W02.1 | The tool error after the target file changes externally during a tool read/write, whether the assistant knows it failed, and whether there is a one-click re-read/retry | stale write, not_found, assistant | fault W02, fault coverage W02 |

#### W03

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| W03.1 | After a git repo goes missing or the dirty state changes, whether the UI probes automatically, and whether the agent refreshes git context next turn | git capability, action menu, env context | fault W03, fault coverage W03 |

#### W04

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| W04.1 | After a remote disconnect, how desktop continuous and mobile replayable each display, reconnect and keep pending | remote disconnect, clientMode, workspaceIdentity | fault W04, fault coverage W04 |

#### W05

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| W05.1 | Whether a pending permission is kept, expired, auto-rejected or bound to the active session on switch/close/disconnect | permission queue, task store, response routing | fault W05, fault coverage W05 |

### P2-2 Cross-session fault isolation

#### X01

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| X01.1 | When A's background main request fails, whether B is completely unaware, whether there is a global toast, and how A's item is marked | inactive failure, active DOM, task list badge | fault X01, fault coverage X01 |

#### X02

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| X02.1 | When A's background compact fails, whether B's toolbar/sidebar is isolated, and how A's marker and the global prompt are shown | inactive compact failure, switch back | fault X02, fault coverage X02 |

#### X03

- worksheet: `recoveryIsolation`
- unanswered questions: 1

| Question | To confirm | Candidate answer summary / verification keywords | Write-back target |
| --- | --- | --- | --- |
| X03.1 | When switching back from B to A's error, how error, queue, buttons and restore failed are distinguished and recovered | switch back, error detail, buttons | fault X03, fault coverage X03 |
