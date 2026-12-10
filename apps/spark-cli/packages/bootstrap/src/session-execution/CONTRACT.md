# Session Execution Shared Material

The native V4 handler used to get the request authorization projection and the finalization lease from the old protocol directory, which inverted the protocol dependency direction. Both entries share the protocol-independent capabilities here, and the old protocol only keeps re-exports for compatibility with existing callers.

The session record is always the only owner of residencyFinalizationCount; a lease cannot replace Core's command admission and busy/idle. The authorization material is frozen only for the current execution, and cannot be added to a persistable intent.

```text
Entry -> copy this turn's authorization -> the original record synchronously holds the lease -> execute/fail -> idempotent release
```

Creates no queue, cache, timer or second copy of session state. Both synchronous exceptions and asynchronous failures keep the original error.

An active restart first cancels the execution, then waits through `waitForSessionResidencyFinalization` for the lease of the original record to drop to zero. A waiter only observes the original count, owns no second lifecycle state, and does not judge safe release by a timeout.

## Switching permission on approval for the current task

Core's `grantPermissionMode` is the task authorization entry, and the runtime exclusively owns the permission, the authorization events and the fixed target queue. The selected guarded/yolo is written through the same transaction: the receipt schema belongs to the CLI contracts, and the queue persistence belongs to the SQLite adapter. The original receipt key stays compatible, and a retry cannot replace an already committed mode.  The Bootstrap broker only hands over the interaction of the current session and waits for the projection commit, and does not store permissions separately.

When a draft has no session parent row, only the memory is updated and the authorization event is published; the first send is saved per the current config. If external activity has already started persisting, the authorization waits for the same in-flight Promise and then judges the path. A formal session keeps the execution/receipt atomic transaction; a repeated approval reuses the original event, does not widen the target, and does not overwrite a later user choice. A cancellation or persistence failure does not publish success; a publish failure keeps the original authorization for retry.

```text
Approval -> runtime -> wait for existing persistence -> draft memory / formal transaction -> authorization event -> original projection commit
```

The entry stays in Core and reuses the original runtime internal dependencies, without introducing a reverse dependency through the Bootstrap facade. For the regression see `core/tests/permission-full-access.test.ts` and `bootstrap/tests/draft-permission-full-access.test.ts`.
