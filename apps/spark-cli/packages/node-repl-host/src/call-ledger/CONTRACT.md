# node_repl call ledger

Spec: `apps/spark-cli/docs/design/v2/tool/20-node-repl-call-ledger.md`.

```text
tools/call → ledger.open(requestMeta) → token (handed to the Worker through workerData)
CUA broker / browser proxy broker receives a request → ledger.resolve(token) → session info is taken from the entry, and facts are written into the entry
toMcpRunResult(run, facts) → trusted keys are taken only from facts
tools/call ends → close(): after that, any request carrying this token is rejected
```

- The ledger is the only source of trusted facts for this call; the result message sent by the Worker is treated only as content, not as facts.
- Facts include the CUA target app, browser screenshots, and the `browserUse` / `computerUse` used for session capability tags: the broker records them when it receives a request with a valid token, whether it succeeds or fails (`docs/design/v2/model/session-features-header.md`).
- There is one token per call, valid only while the entry is open; a cell can only get its own token.
- The broker builds session info only from the entry's `requestMeta` (from the core's MCP request), and does not trust values the Worker reports about itself.
- The browser proxy only forwards and records successful screenshots, and does not change upstream validation and errors; the row-read cost grows linearly with data volume (the main thread is shared by all sessions).
- Known gap: a cell can affect the main thread through `node:inspector`, and the ledger only guards against impersonating the Worker result message (see "Trust boundary" in the spec).

Behavior regression is in `test/call-ledger/`, and the CUA broker side is in `test/cua-bridge.test.ts`.
