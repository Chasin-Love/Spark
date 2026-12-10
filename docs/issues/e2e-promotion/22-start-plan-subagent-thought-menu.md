# Thought Tier Menu Did Not Open in Start Plan Replay

Status: done

2026-10-19, business baseline `52cd1bc1d3`. Confirmed the test was missing a settings initialization barrier; business implementation unchanged. After the fix, `pending-resume-52cd-p-56-isolated-20261019` and `pending-resume-52cd-p-56-default-20261019` both passed 1/1 with no retries, skips, missing fixtures or title protocol errors; the file has been promoted.

- Case: `conversation-session-start-plan-independent.test.ts`; after the Subagent recommendation switches to Start, pick `high`.
- Default replay `pending-resume-52cd-m-56-default-20261019`: settings persistence had confirmed Start; after natively clicking the thought tier trigger, `chat-thought-level-select-item-high` did not appear within 10 seconds. The recording shows the trigger at the bottom of the settings list with the menu unopened.
- The strict replay `pending-resume-52cd-m-56-isolated-20261019` passed the whole case.
- The read-only diagnostic `pending-resume-52cd-extra-c-56-pending-20261019` passed. Records show `pointerdown` hit the trigger, `pointerup` hit HTML, and the menu options still appeared afterwards; so the mouse-up position alone cannot prove the failure cause. In that round the recommendation dialog was already closed, so the original failure cannot be attributed to the closing animation either.
- The initial diagnosis was insufficient to attribute; later, combining the failed round's Host logs and the control disabling implementation, the initialization race below was confirmed. It was not changed to repeated clicks.

```mermaid
sequenceDiagram
    participant T as E2E
    participant S as Settings
    participant M as Thought tier menu
    T->>S: Recommend switching to Start
    S-->>T: Model override persistence confirmed
    T->>M: Single native click on trigger
    S->>S: Initial plugin overview completes, refresh list
    S->>M: refreshing disables controls, closes menu
    Note over T,M: After fix, wait for overview → list first, then operate model and tier
```

This is handled separately from the responsive screenshot issue in the same file: the latter was proven via read-only coordinates and a failure assertion, and a `max-width` CSS transition remains after viewport restore, so an early test click misses. That test fix waits for the real animation to end; this ticket happens at the earlier Subagent settings stage. Both test fixes are kept in the promoted file.

## Comments

2026-10-19 filled in the same-round timing: the default failing round's native click was `15:40:22.532–22.616Z`; the same Host's `plugin-management.getPluginsOverview` completed at `.601Z`, triggering `subagents.list`, which returned only at `.627Z`. The first lookup of the high option was at `.623Z`, right inside the refresh window. `SubagentsSection`'s init callback calls `loadAgents(false)`, whose `refreshing` disables inline controls; `SubagentReasoningField` closes the menu when `interactive=false`. In the passing diagnostic round, the control was already clicked at `15:45:05.516Z` while the overview returned only at `.586Z`, explaining why that round finished the menu operation first.

Test preparation missed the existing settings initialization barrier. It reuses `subagentSettingsReadyCursor`: record the cursor before entering settings, wait for this round's same-Host overview→list to complete, then operate the model recommendation; the single native click and original tier assertions are kept. Refresh and disabling logic are unchanged. Both strict and default replays pass; this only closes the test preparation issue and does not claim all user interactions during initialization are verified.
