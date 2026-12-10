# Scan-code remote-control execution telemetry contract

One execution-service workspace holds one aggregator; its lifetime is not bound to a phone attachment or desktop pane.
Input is CLI live facts; only executions whose trusted command source is mobile, and their subtasks, are taken over;
the returned takeover flag stops the renderer from counting again. PC continuation chats are judged separately as new commands.

The shared aggregation algorithm is reused, and only completion/step is emitted through the injected reporter; the cleaned output goes through Host-only
events to Main's existing TelemetryCore. snapshot/replay does not re-report, dispose clears statistical state,
without changing business commands, tasks, or queues. Subscriptions to a remote Source must check capability declarations first.

Protocol and acceptance: [Conversation telemetry spec](../../../../docs/monitoring/conversation-telemetry-v4.md).
