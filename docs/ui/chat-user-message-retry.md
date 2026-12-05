# Retry Turn (current facts)

The Retry entry lives in the assistant turn actions and sends the V4
`retryTurn { target: { rowId, entityId } }`; the envelope also carries `baseRevision/baseLogEpoch`.
The CLI unified resolver parses the canonical input intent, arbitrates the CAS and generates the new authoritative turn; the UI does not perform the old rewind + resend combination.

The user row itself offers edit/copy. Editing uses `editUserQuery`, a different command and product semantics from retry.
