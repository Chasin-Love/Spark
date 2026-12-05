# Edit submit near a title update did not start a rerun

Status: needs-triage

2026-10-19. Only records the runtime scene; the rejection reason is not yet confirmed, and no business code is changed.

- Case: the third test in `conversation-session-fork.test.ts`, "after an edit rerun, the assistant fork should only copy the edited active branch".
- The formal isolated replay passed; in the default replay `pending-promotion-formal-default-160-20261019`, the first send and the first two Forks passed, and after the third edit there was no model request.
- `08:21:13.016`: Lexical read back the full edited body; `.081`: the test clicked submit; `.091`: the click returned success.
- `.098`: the `sendConversationCommandV4` RPC returned; `.101`: the app called `resyncConversationV4`. In the recording the edit box kept the new text the whole time, with no error message and no rerun.
- The same session title published `session_title_updated` at `.066` with sequence 21. This is close to the submit time, but does not yet prove a revision conflict happened.
- Existing logs only record RPC success and contain no command ACK; UI logs are unusable in the current build for confirming the reason.
- The E2E now reads the existing ACK bridge after a single edit submit and outputs a structured status/reasonCode on rejection; it does not auto-resend and does not wait for the title to finish to bypass the race. A lucky pass on a rerun cannot close this record.

```mermaid
sequenceDiagram
    participant T as title bypass
    participant UI as edit UI
    participant A as conversation command
    T->>A: publish title update sequence 21
    UI->>A: single edit submit
    A-->>UI: RPC returns, ACK reason still to be captured
    UI->>A: resync
    Note over UI: edit box kept, no model request
```

The failed recording and logs are at `packages/desktop/.e2e-artifacts/pending-promotion-formal-default-160-20261019/`.

A second independent scene: `pending-promotion-formal-isolated-167-20261019`
in `conversation-session-edit.test.ts`. After the first test's initial edit there was no rerun request;
the title update published at `08:27:31.504` with sequence 22, followed by a resync call at `.527`.
The same file's second test, "edit resend after interruption", passed. The first test likewise added a single-submit ACK assertion,
without changing click counts or model responses to dodge the failure.

## staging 52cd1bc1d3 rerun

The two edit regressions of `pending-resume-52cd-167-pending-20261019` passed,
and the three Fork regressions of `pending-resume-52cd-b-160-pending-20261019` passed; the old edit rejection has not been captured again, so this ticket cannot be closed on that basis.

This round's Fork also failed once in the input phase after a cold resume, before any edit command ran, and must be kept separate from this ticket.
The read-only diagnostic `composer-input-admission.json` records: at `13:34:14.066` and `.166`,
the editor had `contenteditable=false` and the model selection was still empty, yet the test helper had already written the prompt through the Lexical bridge.
That helper lacks an editable-state admission check, and an independent regression also proves it would overwrite an old draft while continuously disabled.
The fix is limited to the E2E helper, which waits for real input to open before writing; it does not resend commands or change the business implementation,
and it cannot be used to explain the earlier edit ACK anomaly either.

After the fix, the 3 Fork regressions of `pending-resume-52cd-c-160-pending-20261019` passed,
and the native diagnostics confirmed the input stayed empty while disabled, with this prompt appearing only after editing opened. The related helper unit tests pass 12/12,
with no new fixed delays or send retries; this ticket's original edit rejection is still to be confirmed.
