# Conversation execution telemetry contract

The only state owner is one workspace's live-fact aggregator; it only produces statistics and does not accept or reorder business input.
Events are emitted through the injected reporter; shared does not depend on UI, Node I/O, or network. The Desktop UI keeps the ARMS adapter,
and the scan-code remote-control execution service emits only completion/step. Input sources are fixed per command; snapshot/replay does not re-report.

Protocol and acceptance: [Conversation telemetry spec](../../../../docs/monitoring/conversation-telemetry-v4.md).

Main injects \`trackPendingReport\`; the dispatcher synchronously registers the full delivery Promise when receiving an event.
Exit waiting and timeouts are managed separately by TelemetryCore; the dispatcher creates no second pending set or exit timer.

First-response attribution is frozen only by this owner. No new fields may be added to the old strict fact channel; independent admission and
model.request.metrics merge through the App-internal ConversationTelemetryInput, reusing the existing bounded buffer.
Supplementary notifications with the same eventId as an original fact are deduped per channel, and Token metrics do not accumulate again.
The targeted timing test entry required by this review:
\`pnpm exec vitest run --config packages/shared/vitest.config.ts\`. The config discovers only
\`packages/shared/test/messageTelemetry.test.ts\`; the App full unit tests are not restored.
