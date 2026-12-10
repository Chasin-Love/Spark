# topic-resource-tool

Based on [session tool design](../../../../../../../docs/architecture/forge-app-control-design.md) 0.8. `ReadTopicResource` is the only successor of the original `ReadSessionContext(topic, attachment)`.

- Public surface: the tool names and input/output schemas of `contract.ts`; the ToolEntry of `../handlers/read-topic-resource.ts`. `reader.ts` is an internal implementation.
- Input `{ inputId?, messageId, index? }`, matching the resource index of attachments the Host writes into the topic history; `index` defaults to 0. Output `{ status, path, fileName, mime, bytes, messageId, index }`.
- Authorization comes only from the latest real user input in the current session that carries `botGroupSource`; when `inputId` is passed, the resource must be in that snapshot's resource index; the Host port then validates by the authorization ID. The model cannot specify another session.
- Side effect: after reading the resource through the Host port, it writes a managed binary artifact kept for the session's retention period, so it is not read-only; `sideEffectScope: "session"`, no approval needed, timeout 5 minutes.
- Registration: registered only when the runtime injects `topicResourcePort`, with deferred exposure; not part of the dynamic-workflow gray gate; disabled for workflow actors.
- Errors: a missing port, no authorization, an unindexed resource, or a size or encoding mismatch all throw, with no fallback to other sources.
