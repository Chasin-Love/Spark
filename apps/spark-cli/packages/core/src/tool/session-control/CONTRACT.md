# Session control tool boundary

The trusted startup assembly injects `SessionControlBinding`. CLI and App each use the core package's facade, input schema and result schema. The tools only validate, call and map results, and do not access storage, the network or the runtime implementation.

```text
Startup binding → root runtime → registry / executor → tool → core facade → production port
```

Tool names carry no run-location prefix: the standalone CLI registers 8 in total (ListSessions, ReadSession, CreateSession, ForkSession, SendToSession, WaitSessions, InterruptSession, RenameSession), and the App also registers ListProjects, OpenSession, SetSessionArchived and SetSessionPinned. A same-named tool picks the CLI or App variant by the trusted binding (`sessionControlToolsByKind`), and the first assembly and the branch refresh use the run location recorded by the same runtime, never falling back to the other. The permission rule name is `session_control.<method>`. An argument pointing to an existing session can pass a full reference or `sessionId`. The model cannot choose the source, the caller or the authorization scope. The handler checks the root session and runtimeScope again; sub-agents are not injected with control.

All tools are deferred and have a searchHint. Read and wait are readOnly / none; the rest are system and needsApproval, decided by the existing executor permission flow. The result budget is 32 KiB, and anything over goes to an artifact. Cancelling a wait does not stop the target; a write request that may already have been accepted must be reconciled with the original requestId.

The test entry is `packages/core/tests/session-control/tools.test.ts`; contract.test.ts in the same directory verifies the finite set.
