# 01 — Sending right after creating a task in the same project fails the first message

Status: needs-triage

## Symptom

- In task A's view, click "New task" to enter a draft in the same project (same workspace), and send within 0.5-1 seconds.
- The send fails within about 10 ms, showing the SEND_FAILED banner ("Failed to send. Try again later."), with the original text left in the input box. The Agent never received the message.
- Sending again after a short wait succeeds.

## Timeline (2026-10-27 desktop E2E runtime evidence)

```
Renderer (SessionPane)                                        Agent
0     task A -> same-workspace draft (readiness gateKey unchanged)
      first frame reuses old state "ready" -> prewarm session #1's createSession sent ──▶ queued
      in the same commit, the readiness effect switches to "checking"
+126  gate=checking -> prewarm disabled -> #1 marked retiring (request in flight, cannot cancel)
+157  gate=ready -> prewarm re-enabled -> wait for #1 to settle
+305  send button is clickable
+513  click send -> waitForSession finds current.retiring -> throws "草稿会话已切换，请重新发送"
+865  ◀── #1 ack -> deleteSession(#1) -> createSession #2 ──▶
+1209 ◀── #2 bound (sends succeed only after this)
```

## Evidence

- With the gate not enabled under a task view, the state is written as "ready": `packages/ui/src/v4/composer/useDraftModelReadinessGate.ts:68`, `:144`; switching to a same-workspace draft leaves gateKey unchanged, so the first frame reuses that state.
- Sending while the prewarm session is retiring fails directly: `packages/ui/src/v4/composer/useDraftSessionPrewarm.ts:227-228`, `:245-249`.
- Run records: `desktop-e2e-20261026-192330-465`, `desktop-e2e-20261026-195806-698`. In the Agent log, B's prewarm session #1 is closed as soon as it acks and #2 is created; B never had `v4 prompt admitted`; the ARMS buffer has `send_result status=fail reason_code=composer_error`.

## Impact

A real user who creates a task in the same project and sends quickly (including the one-click send entry on a draft) hits one send failure and must resend manually.

## Possible directions (undecided)

- When the readiness gate switches from disabled to enabled, do not reuse the old "ready"; or
- forbid sending while prewarm is rebuilding, or send only after the new prewarm session binds.

## Source

Found on 2026-10-27 while writing E2E MCPW09 on the dynamic MCP branch. The related files have not changed since release baseline `2a04205f08`, so this branch did not introduce it; this branch does not fix it.

## Comments

- 2026-10-27: the user decided MCPW09 would not fix the product and not resend, instead waiting a fixed 2 s after creating a draft before sending (`MCPW09_DRAFT_PREWARM_SETTLE_MS`). The product race remains; this Issue stays `needs-triage`.
