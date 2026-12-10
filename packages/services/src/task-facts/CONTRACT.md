# task-facts

The only application entry for session fact ingestion and command handoff. No SQLite, Agent process, timers, UI, or second state cache; storage, CLI sources, and event publishing are injected through ports.

- The CLI owns title/source, created/updated, lastOutcome, and deleted; the Host only projects these facts.
- \`ingest\` accepts sessions-index summaries that already passed protocol schema validation and does not use the Host clock. Both summaries and reconcile pass the persistent \`parentSessionId\` as \`forkedFromTaskId\`, so first admission at the storage layer uses the same parent identity; this module does not infer projects.
- \`mutate\` runs the CLI native command first, then confirms with reconcile; failures throw directly, with no optimistic SQLite write.
- \`reconcile\` only queries rows missing from the snapshot or carrying a degraded handoff intent, at most 256 per batch. Missing/nonexistent rows are marked orphan and kept; only an explicit deleted hides them.
- Subscription generation/watermark is checked after every await; late results cannot overwrite newer frames. Organization state is owned by the project service; this module does not modify pin/archive/read/project.
- Desktop continuous / phone replayable share the CLI owner; protocol transport, READY, and CommandInbox FIFO and dedupe stay in the original protocol layer.
- Title/deletion intents are only a legacy-version handoff. bit 1=delete, bit 2=title, bit 4=orphan, bit 8=ownership decided; clearing confirmed bits is done by the storage transaction.

Cold-recovery child index repair runs through the minimal listSessions/listTaskMetas/removeSubagentIndexRow ports, 64 per batch, existing-only, checking workspace identity and subscription generation row by row; it deletes only hidden indexes the CLI explicitly marks subagent_child, workflow_child, nested_workflow_child, selection_side_chat, never bodies. fork, workflow_parent, unknown types, and identity-unconfirmed records are kept; list hiding does not change the auxiliary conversation's chat ability.
