# Duplicate compact wrongly queued during auto compaction

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. Per the user's request, this round only maintains E2E and does not modify business logic.

- Spec: [K05](../../conversation-session-case-catalog.md) requires rejecting duplicate compact during one session's compaction.
- Reproduction: with the auto summary request held in a controlled hang, sending `/compact` again got the command queued; after auto compaction finished, a manual compaction started, and later text/goal items were blocked.
- Root cause: [compact admission](../../../apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/goal-compact.ts) only checks `activeTurn.kind=compact`, the manual controller and already-queued compacts. Auto compaction is an internal stage of a prompt turn and misses the duplicate check.
- Regression: [compact-auto-actions](../../../packages/desktop/test/e2e/conversation-session/context/manual-review/pending/conversation-session-compact-auto-actions.test.ts). Keep the failing assertion; do not work around the problem by releasing the wrongly created manual compaction.
- Evidence: `packages/desktop/.e2e-artifacts/pending-promotion-recheck-extra-2-1-20261016-02001f1247/`. The log shows `compact.auto.completed` first, then `compact.started` (`inputLength=8`); the network capture shows the second summary request staying pending.

Acceptance: during auto compaction, a duplicate command is explicitly rejected and the queue gains no maintenance item; after the original summary is released, the pending input and text/goal queues keep consuming.

The 2026-10-19 formal replay added an independent occurrence: the first case of `conversation-session-compact-timeline-projection.test.ts`.
`pending-promotion-formal-isolated-186-20261019` at `08:51:09.606` recorded
`compact.auto.completed`, then `compact.started` at `08:51:10.026` (`inputLength=8`).
The extra summary started at `.240`, and with no fixture it returned 500, so the SDK then requested twice more; the default round wrongly hit the old shared response.
The old E2E's UI assertions finished before the extra summary, so both rounds exited zero, which does not count as passing.
That E2E was changed to check the compact lock rejection ACK for the duplicate command, removing the brief no-request observation window;
no response is added for the extra summary. Formal promotion must keep this failure; the second case's manual failed projection needs independent judgment.

## staging 52cd1bc1d3 rerun

`pending-resume-52cd-e-186-pending-20261019` again confirmed the first case is a business defect:
while the auto summary sat in a controlled hang, a single `/compact` got the structured ACK
`{"revisionAtDecision":20,"status":"accepted","type":"compact"}`, not the contract-required rejection.
This round failed immediately at the wrongful admission, without adding a summary response or resending the command; the network capture had no Missing Fixture.
The same file's second case, the manual failed historical projection, passed 1/1; the pending assistant convergence after the first case is still unverified.
Kept pending; no business implementation changes this round.

## 2026-10-20 rerun evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-905-pending-20261019` also reproduced the same chain: the Agent recorded `compact.auto.completed` at `16:18:15.343Z`, then `compact.started` at `.689Z` with `inputLength=8`. The extra summary request stayed hung, making the UI time out waiting for auto/success. The final timeout cannot be attributed to a missing success response; the wrongly created manual compaction itself already violated the admission contract.
