# Chat Composer Placeholder

The chat input placeholder now splits by task state and terminal width:

- Idle, no history messages (desktop): `Ask Forge anything, @ for files, folders, or whiteboards, / for commands or agents, $ for skills, # for related conversations`
- Idle, no history messages (mobile Web remote control): `Ask Forge anything…`
- Idle, with history messages: `Ask for follow-up changes`
- Task in progress: `Keep typing to queue follow-up changes`

Design constraints:

- The new-task placeholder copy only shows when the message list is empty
- A historical task shows the follow-up copy whenever it already has messages and is not currently processing
- `submitting`, `creating`, `restoring`, `streaming` are all treated as the processing state, so the placeholder never flashes back at the moment a task starts
- The processing state does not lock input, it only changes the placeholder, making it clear the user can keep typing into the queue
- The mobile Web remote control new-task copy stays short; the full `@` / `/` / `$` / `#` capability hints are carried by the action entries below the input box
- The mobile Web remote control placeholder shows at most two lines, as layout protection against longer i18n copy; it must not cover the toolbar below
- Desktop keeps showing the full capability hints, unaffected by the mobile trimming rule
- The copy is configured through i18n, currently providing `en-US` / `zh-CN`

## First-send handoff

Between the send start and the authoritative input projection takeover, the processing state keeps deriving from the local submitting and the projection store's
`optimisticCommands`; no new placeholder state or delay is added. The processing state takes precedence over "no history",
so after the ACK clears the body, the new-task hint never flashes back before the message projection arrives. Once the command projection takes over, the state is derived again from the current
session control state and history messages; failure rollback follows the existing command removal boundary.

The command projection gets the existing store for the command's target session and releases the lease after the command completes. While the first send waits for prewarm,
the page lease captured by the send callback may still be empty, so it must not decide whether to register the pending projected command; switching pages must not register an old command
into the new page's store. Projection registration and cleanup always use the same target lease.

CST01 records the real editor placeholder's DOM changes: between the first send clearing and the message projection arriving,
the new-task hint must not show; after completion, the follow-up hint shows. Keep the desktop full copy, the mobile short copy and the existing theme/i18n.

## Projection waiting on existing-session switch (SSV01)

When a sessionId exists but the current session snapshot has not arrived yet, the input box does not show the new-task placeholder. Keep the same editor and that session's draft; once the snapshot arrives, directly show the running-queue or existing-history hint. Send and stop are still decided by the current session's authoritative state, never borrowing the previous session's snapshot and adding no delay. Desktop and phone share this rule.

Within the same waiting window, the model selection owner never treats an empty selection's new-task default as existing-session config. The model menu isolates display and animation per session; only the current session's known selection may show, and restoring config never triggers the user-change animation.
