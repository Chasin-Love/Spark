# Active transcript

`projectActiveSessionMessages(messages, session, rewindEvents)` projects the persisted message ledger into the active branch.

- The input is all persisted messages of the session, the session row (taking `revert`) and the `RewindTriggered` events; a pure function that does not read or write storage.
- Consecutive rewinds prefer the `keptMessageIDs` the runtime saved at that time, to avoid reviving an old branch; an unusable rewind event without a `createdMessageId` does not trim messages.
- The success receipt of the internal `/rewind conversation` is not conversation content, and is removed in the projection.

`isTranscriptVisibleMessage(message)` reuses the product projection policy, and keeps only real user input, visible replies and timeline events; hidden user messages such as runtime reminders, environment information and interruption markers are not returned.

Callers: the Spark protocol's `session/messages`, `session/read` and the standalone CLI's `ReadSession`. A protocol read keeps the original full message shape, and whether to filter further by visibility is decided by the caller.
