# Conversation Session Fault E2E Coverage Matrix

This doc aligns, one by one, the product fault cases in [conversation-session-environment-fault-catalog.md](./conversation-session-environment-fault-catalog.md) with the later WDIO E2E coverage status.

Core principle: a fault case must have a product conclusion before a stable assertion can be written. `decision-needed` must not pose as `covered`; `covered` must have independent setup/action/assert and automation evidence.

## Coverage Status Definitions

| Status | Meaning |
| ----------------- | ------------------------------------------- |
| `decision-needed` | Product expectation not confirmed, no stable assertion can be written |
| `missing`         | Product expectation already accepted, but no independent automated assertion yet |
| `covered`         | Covered by an independent automated assertion |
| `failing`         | An automated probe exists, but the current implementation does not meet the product expectation |
| `partial`         | Only a weak assertion or adjacent semantics covered, cannot count as full proof |
| `ignored`         | Product confirmed the current version does not cover it |
| `invalid`         | Product confirmed this combination is pruned by a prior rule |

## Fault Test Abbreviations

A fault spec may be registered in the form `manual-review/pending` before the formal directory; pending still counts as `missing` and cannot count into `covered`.

| Abbrev | Spec                                                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------- |
| NQ   | `packages/desktop/test/e2e/conversation-session/queue/conversation-session-turn-error-queue-preserved.test.ts` |

## Current Statistics

| Scope | Count |
| ---------------------- | ---: |
| Product fault rows |   40 |
| decision-needed        |   36 |
| missing accepted fault |    4 |
| covered                |    0 |
| failing probe          |    0 |
| partial                |    1 |
| ignored                |    0 |
| invalid                |    0 |
| Automation abbreviations |    1 |
| Referenced automation abbreviations |    1 |
| Specs with test declarations |    1 |
| Specs containing skip/only |    0 |

## N. Model/API Request Faults

| ID  | Coverage status        | Automation | Notes |
| --- | --------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| N01 | decision-needed |        | Main model request returns 401/403 |
| N02 | decision-needed |        | provider not configured or API Key missing |
| N03 | decision-needed |        | Main model request returns 429 |
| N04 | decision-needed |        | Main model request returns 502/503 |
| N05 | partial         | NQ     | Formal isolation and default replay both pass: after a 500 the queue is kept, auto consumption paused, and resumes after explicit continue; the provider message/code and error card are not yet asserted independently, not counted as full coverage |
| N06 | decision-needed |        | DNS/connection refused, no response headers received |
| N07 | decision-needed |        | Request timeout, no response headers for a long time |
| N08 | decision-needed |        | 200 but the response is not valid model JSON/SSE |
| N09 | decision-needed |        | title/sidecar request fails |

## S. SSE Streaming Faults

| ID  | Coverage status        | Automation | Notes |
| --- | --------------- | ------ | --------------------------------------------------------------------------------------- |
| S01 | decision-needed |        | Response headers returned, then disconnect without any SSE event |
| S02 | decision-needed |        | Stall after `message_start` / thinking already has a pending diagnostic; only current facts are collected, not counted as covered |
| S03 | decision-needed |        | Stall after text delta already has a pending diagnostic; the final product semantics of partial are still to be confirmed |
| S04 | decision-needed |        | SSE event JSON malformed                                                                |
| S05 | decision-needed |        | provider sends an error event in SSE |
| S06 | decision-needed |        | The six kinds of cutoff already have real idle-timeout/recovery diagnostics; the final UI/exhaustion semantics are still to be confirmed |
| S07 | decision-needed |        | provider keeps sending late SSE events after stop |

### Confirmed Recovery Sub-boundary Evidence

| ID     | Coverage status | Automation            | Notes |
| ------ | -------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| S02-R1 | partial  | Core focused unit | The reasoning-only retryable stream break/idle timeout has proven the safe anchor, new assistant message id and discard event; the pending fault-stream E2E has been added but is still not counted in the top-level fault coverage statistics |

The assertions and evidence boundary of the pending diagnostic are in [conversation-session-sse-stall-e2e-diagnostic.md](./conversation-session-sse-stall-e2e-diagnostic.md). It covers the real Desktop → Host → CLI → provider → V4 UI chain, but before the top-level product conclusion is confirmed no fault automation abbreviation is registered and it is still not counted as covered.

## C. Compact Fault Aliases

`C01-C03` are environment-fault view aliases of the main path `F09/G11/G12`. They add no unique product case, but must stay consistent with the decision status of the source case.

| ID  | Coverage status | Automation | Notes |
| --- | -------- | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| C01 | missing  |        | F09: both the streaming main leg and the non-stream fallback leg of manual compact fail (ruled: completed + failed marker + retry, stable assertion E2E to be added) |
| C02 | missing  |        | G11: automatic compact fails 3 times in a row (ruled: continue execution without compression + circuit breaker, stable assertion E2E to be added) |
| C03 | missing  |        | G12: automatic compact is stopped (ruled: aligned with ordinary stop, pendingAction stays on the timeline, stable assertion E2E to be added) |

## D. File System/Storage Faults

| ID  | Coverage status        | Automation | Notes |
| --- | --------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| D01 | decision-needed |        | session history write ENOSPC |
| D02 | decision-needed |        | Disk full while a tool is writing a workspace file; current fault injection is limited to parent directory creation, non-atomic writes or deletes, and the default atomic temp/rename is not injected |
| D03 | decision-needed |        | app data permission denied when saving provider settings |
| D04 | decision-needed |        | session snapshot file corrupted at startup recovery |
| D05 | decision-needed |        | Long streaming log/artifact write fails |

## L. App Lifecycle/Process Faults

| ID  | Coverage status        | Automation | Notes |
| --- | --------------- | ------ | --------------------------- |
| L01 | decision-needed |        | User switches to another app or minimizes |
| L02 | decision-needed |        | Close the current window without quitting the app |
| L03 | decision-needed |        | Reopen after quitting the app |
| L04 | decision-needed |        | renderer reload/crash       |
| L05 | decision-needed |        | host process crash/restart  |
| L06 | decision-needed |        | agent process crash/exit    |
| L07 | decision-needed |        | System sleep/wake |
| L08 | decision-needed |        | App closed/quit while compacting |

## W. Workspace / Tool External Changes

| ID  | Coverage status        | Automation | Notes |
| --- | --------------- | ------ | --------------------------------------------------- |
| W01 | decision-needed |        | workspace directory deleted or renamed |
| W02 | decision-needed |        | Target file modified/deleted externally during tool read/write |
| W03 | decision-needed |        | git repo does not exist or dirty state changes |
| W04 | decision-needed |        | remote workspace SSH/WSL/Docker connection drops |
| W05 | decision-needed |        | User closes or switches session while a permission request is pending |

## X. Cross-Session Fault Isolation

| ID  | Coverage status        | Automation | Notes |
| --- | --------------- | ------ | -------------------------------------- |
| X01 | decision-needed |        | A running, B active, A main model request fails |
| X02 | decision-needed |        | A compacting, B active, A compact fails |
| X03 | decision-needed |        | A error, B active, switch back to A |
