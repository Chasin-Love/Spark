# Share dialog interaction

This module connects the share dialog, scope transactions, and precheck requests. The public entries correspond to UI display, the store action factory, and request/response handling; consumers must not import implementations from unregistered files.

- conversationShareSelectionStore is the only owner of the scope draft: ticking only modifies pending, confirm submits, cancel rolls back; close, session switch, and publish lock follow existing semantics.
- SessionPane is the only owner of the precheck cache and publish state. The module receives references and callbacks, keeps no second cache, and writes no database.
- Requests invalidate by generation, and effect cleanup stops stale responses from writing back; response handling also validates the current scope. Metadata commits only after entry build succeeds, and processing exceptions write a retryable block.
- Order: user ticks -> store draft -> SessionPane starts precheck -> current generation commits the cache -> results are shown; the final scope changes only after confirm.
- The dialog uses externally controlled state; closing is forbidden while publishing, and Esc during selection only cancels the scope draft. Phone remote control adds no share entry.
- Validity selection shows only the precheck-returned \`ttlOptions\` (same authority as publishing), and the draft value belongs to conversationShareSelectionStore; \`resolveConversationSharePublishTtlMs\` is the single value rule shared by display and publish, never caching the server range in the module.
- The split entry stops store consumers from loading React views just to load the action factory. Shared UI, i18n, logging, and service types are accessed through existing dependencies.
- Settings-page share management (\`SettingsShareManagement\`, desktop only): list, cursor, and row state are held by the component itself, the server response is the only truth, and there are no optimistic updates; it offers only copy, open, jump-to-conversation, stop/resume, delete, never modifying permissions or validity. Jump targets read only the Host local task index (\`listTaskList\`'s \`taskIds\`), shown only on a hit, with navigation done by Root-injected \`onOpenTask\`.
