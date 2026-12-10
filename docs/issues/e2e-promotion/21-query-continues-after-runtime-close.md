# After Archiving and Deleting a First-Run Task, the Closed Runtime Keeps Querying

Status: needs-triage

2026-10-19. A formal replay found the following sequence; business code is not yet changed.

- Scene: `pending-promotion-formal-isolated-176-20261019`, `pending-promotion-formal-default-176-20261019`; the case is `conversation-session-deleted-task-restart.test.ts`.
- The original E2E mistook the answer marker in the user prompt for the assistant being done and archived/permanently deleted early; that test barrier error is fixed to watch the assistant body instead.
- That misoperation also exposed a runtime anomaly. In the isolated round, `turn.started` was at `08:35:47.120`, `dynamic_workflow.service.closed` at `.260`; afterwards `model.request.started` still appeared at `08:35:48.036`, completing at `.141` and attempting title generation, reporting `ApiProviderModelRuntime 必须先 start() 再创建 Model` ("must start() before creating a Model").
- The default round showed the same error at `08:36:17.113`. Both happened before app restart or after-cleanup, so they cannot be dismissed as test-teardown log noise.
- To verify: whether closing the session misses cancelling a query still in first-run preparation, and whether async title generation shares its lifecycle with runtime shutdown. Current evidence is insufficient to pinpoint the leak.
- TSL20 only verifies cold-start isolation after deleting a completed task; fixing its precondition barrier does not mean this race is fixed; deletion mid-run should have its own business regression.

```mermaid
sequenceDiagram
    participant UI as Task UI
    participant Q as First-run query
    participant R as Runtime
    UI->>Q: Send first message
    UI->>R: Archive and permanently delete
    R-->>R: Close service
    Q->>R: Later model request completes, generate title
    R-->>Q: Runtime not yet started error
```

Logs are under `runtime-logs/0-0/agent/` of the run IDs above; the corrected E2E still needs both formal replay rounds.
