# Channel reply tool entry

Keeps the `ReplyToChannel` implementation and public import path. The default registration, the Host default send wiring and the model call hint are only disabled by comment; permission, protocol and send implementation are unchanged; the later plugin is not yet implemented. The contract only references the original ToolEntry and the shared input and result schemas.

- User input is bound by the parentID of the assistant that owns the actual tool call, and the authorization of a later queued message is not taken.
- Sending is done by the existing Host port; the tool does not create a new channel connection or copy the task binding.
- The deferred classification and the non-read-only and non-concurrency-safe attributes are kept; cancellation, argument validation and permission semantics are unchanged.
- A clarification result does not mean it was sent; recovery or retry does not synthesize user authorization.

Runtime regression is in `tests/reply-to-channel.test.ts`.
