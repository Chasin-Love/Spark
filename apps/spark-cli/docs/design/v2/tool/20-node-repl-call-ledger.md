# node_repl call ledger: trusted facts in results come only from outside the Worker

## Background

Each call of `mcp__node_repl__js` opens a new Worker in the node-repl-host process, and executes JavaScript written by the model
(hereafter the cell). Besides the cell, the Worker also holds the host's bridge (browser, Computer Use) and wrap-up code; the wrap-up code
sends the run result to the main thread through `worker_threads.parentPort`, and the main thread takes the **first message** as the result, and assembles the MCP
tool result.

Several items in the result's `_meta` are used by downstream as trusted facts:

| key                                                     | Downstream use                                                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `zcode/nodeReplCuaApp`                                  | The tool card shows the icon of the operated app (`docs/cua/cua-tool-app-identity-summary.md`)                                   |
| `zcode/browserScreenshotContentIndices`                 | core uses it to judge which images are browser screenshots explicitly taken by the model, and decides whether to save the original image to disk                                             |
| `zcode/nodeReplBrowserUse`, `zcode/nodeReplComputerUse` | core uses them to tag the session capability labels `browser_use` / `computer_use` (`docs/design/v2/model/session-features-header.md`) |

Originally these items were recorded by the bridge in the Worker into the run state, and sent to the main thread with the result message (the latter two were added by MR !3207, and the first
version was the same). The cell can use the full Node `require`: it can
send a forged result first through `require("node:worker_threads").parentPort.postMessage(...)`, and the main thread cannot tell the difference,
so all these facts can be forged (MR !3207 review CR-01). vm is not a security sandbox
(`core/src/repl/node-repl-session.ts`), and no channel exists inside the Worker that the cell cannot write to: a private MessagePort can
also be intercepted by rewriting `MessagePort.prototype`, so the fix cannot stay inside the Worker.

In addition, the two brokers originally trusted session information such as `sessionId` and `runtimeScope` in the request directly. The cell bypasses the bridge,
sending requests straight to the broker, it can impersonate another session, or impersonate the main session inside a subagent.

## Goals

- Trusted facts are recorded only by the main thread when it **actually receives a call request**; a result message impersonating the Worker cannot make them true. For the scope of this guarantee see
  "Trust boundary": the cell can still affect the main thread through `node:inspector`.
- The session information used by the broker comes only from the MCP request sent by core (`com.zcode/request-context`), and values self-reported by the Worker are not trusted.
- Model-visible behavior is unchanged: the content of tool results, error wording, and the execution results of the browser and Computer Use are all the same as before.

## Non-goals

- The trust level of other `_meta` keys is not changed. `zcode/browserUse`, `zcode/toolSurface`,
  `zcode/browserTurnScreenshot` and so on are still written by the Worker and can still be forged by the cell; they are not treated as trusted facts.
- The cell is not stopped from connecting to the broker directly to send requests: that is itself a real call, and the ledger records it as usual.
- The built-in `js` tool in core (`core/src/tool/handlers/node-repl.ts`) is not handled. It is not on the production path,
  and the record interface of `NodeReplSession` stays unchanged for it to use.

## Design

```text
node-repl-host main thread (trusted)                                Worker (cell and bridge, untrusted)
──────────────────────────────────────────────                 ──────────────────────────────
tools/call ──▶ ledger.open(requestMeta) ──▶ token of this call ──workerData──▶ bridge
                                                                       │
CUA broker  ◀──────── { token, method, input } ────────────────────────┤
  │ token → ledger entry; session info is taken from the entry's requestMeta                        │
  │ on receiving a request, record facts.computerUse (including rejected ones)                       │
  │ subagent → reject; execute; record the target app from the response → facts.cuaApps              │
  ▼                                                                    │
CUA Helper                                                             │
browser proxy broker ◀── { token, op, … } ────────────────────────────────┘
  │ token → ledger entry; session info is taken from the entry's requestMeta; swap in the upstream token
  │ on list / execute record facts.browserUse; forward, screenshot response → facts.browserScreenshots
  ▼
Browser broker of the Spark main process (bootstrap)

Worker result message (may be impersonated) ──▶ toMcpRunResult(run, facts)
                                   Trusted keys take only facts, and ignore same-name fields in run
When tools/call ends ──▶ the ledger entry is closed: afterwards any request with this token is rejected
```

### Ledger and token

- Each `js` call opens one ledger entry, generates a random token belonging only to this call, and hands it to the Worker through `workerData`.
  It replaces the CUA broker token that the whole process used to share; the browser bridge used to read the upstream token from an environment variable, and now likewise
  uses this call's token.
- After the broker receives a request it finds the entry by token. If it cannot be found (forged, expired) the request is rejected, with the same wording as the original token validation failure.
- The entry is closed when `tools/call` ends. A request arriving late after a timeout or cancellation is no longer accepted, and does not rewrite a result already returned.
- The cell only gets the token of its own call, so at most it can make its own call record one more real call, and cannot affect other sessions or calls.

### CUA broker

- Session information (`sessionId`, `runtimeScope`, workspace, `turnId`, trace and so on) is built by the broker from the entry's
  `requestMeta`. The construction rules are moved over as is from the original Worker-side `requestContext`, and the error wording for missing fields is unchanged.
  The Worker only sends `{ id, token, method, input }`.
- When the entry's `runtimeScope` is subagent, the broker rejects and returns `Computer Use is not available in subagent`.
  The original same-name check on the Worker side is kept, and the normal path behavior is unchanged; the broker's check covers requests that bypass the bridge.
- Right after the token resolves to an entry, `facts.computerUse` is set to true, recorded before request format validation and the subagent check: rejected requests,
  runtime throws, and results with `isError` all count as a real attempt (the criterion of the session capability label `computer_use`, see
  "Supplementary rules for BUA/CUA labels" in `session-features-header.md`). Attempts that did not reach the broker (only SDK bootstrapping, the Worker-side
  bridge's subagent rejection) are not recorded.
- The target app identity is read from the producer's `app-associations` when the broker gets the runtime result, with the same rules as the original
  bridge-side `readPrimaryAppIdentity`: only `primary` is taken, and within one cell a later occurrence overrides an earlier one.

### Browser proxy broker

- The main thread adds a local socket service (a `.sock` file on Linux/macOS, a named pipe on Windows), forwarding the Worker's
  browser requests to the browser broker of the Spark main process. The upstream address and token are still handed by Spark to node-repl-host through the environment variables
  `SPARK_NODE_REPL_BROWSER_BROKER_SOCKET` / `_TOKEN`, and are read only on the main thread;
  when the Worker is started these two variables are removed from its environment.
- When forwarding, the entry's `requestMeta` is used to rewrite `runtimeScope`, `sessionId`, `turnId` and trace, and the upstream token is swapped in.
  The other fields are forwarded as is, and the upstream schema validation and errors are unchanged.
- When the upstream is not configured it directly returns `Browser control is unavailable for this node_repl session`, consistent with the original Worker-side
  wording. The over-limit wording also keeps the original text by direction: a request over 1 MiB is `Node REPL browser broker request exceeded 1 MiB`
  (the wording of the original upstream broker), and a response over 32 MiB is `Browser broker response exceeded the 32 MiB limit` (the wording of the original Worker-side
  bridge).
- The proxy runs on the main thread shared by all sessions, so the cost of reading lines must grow linearly with the data volume: data chunks are first stored in an array, a newline is searched for only in the newly arrived chunk,
  and once found they are joined in one go; only the response of the screenshot command parses JSON, only once, and what is forwarded is still the original bytes.
- Right after the token resolves to an entry and `op` is `list` or `execute`, `facts.browserUse` is set to true, recorded before checking the upstream and forwarding:
  an upstream error or a command with `ok: false` also counts as a real attempt (the criterion of the session capability label `browser_use`).
- The response is forwarded to the Worker as is. When the `screenshot` command of `execute` succeeds and carries an image, the image is recorded into `facts.browserScreenshots`.
- When the connection on the Worker side drops, the upstream connection is closed; the browser broker already treats the peer disconnecting as cancellation.

### Result assembly

`toMcpRunResult(run, facts)`：

- `zcode/nodeReplCuaApp` takes the last of `facts.cuaApps`; `run.cuaApp` is ignored.
- `zcode/browserScreenshotContentIndices` is derived by matching `run.images` against `facts.browserScreenshots` byte by byte
  (the matching rule is the same as the original rule of `NodeReplSession`, extracted into a public pure function of core for reuse); `run.browserScreenshotImageIndices`
  is ignored. Even if the cell impersonates a result and puts the bytes of a real screenshot into `images`, what is marked is indeed that screenshot.
- `zcode/nodeReplBrowserUse`, `zcode/nodeReplComputerUse` are set only when `facts.browserUse`, `facts.computerUse` are true:
  they are written as `true`; `run` has no corresponding fields, and an impersonated result message carrying same-name fields is not trusted either.
- Same-name keys written through the sandbox meta channel (`setResponseMeta`, `emitStructuredResult`, embedded `_meta`) are deleted first,
  handled the same as before.

## Trust boundary

- Every entry in the ledger corresponds to one real request that reached the main thread broker. Impersonating the Worker result message cannot add any record to the ledger.
- **Known gap: the cell can affect the main thread through `node:inspector`.** Code in the Worker can use
  `inspector.Session#connectToMainThread()` to connect to the inspector of the node-repl-host main thread, execute code on the main thread, and then alter
  the ledger, result assembly, or read the main thread's environment variables (MR !3219 review SG-01, confirmed feasible by testing). This capability existed before the ledger was introduced,
  and was not introduced by the ledger. Until it is closed, the ledger can only guard the path "impersonating the Worker result message", and cannot be treated as a strong guarantee against the cell.
  - Current trade-off: what is affected is only the statistics signal and the tool card display, and no permissions are involved; triggering it requires deliberately writing such code.
  - The `inspector` family of modules is not disabled in the cell's module loading: `node_repl` is a general JavaScript execution tool, and libraries relying on
    inspector (profiling, coverage collection and so on) would then error, affecting the user's normal use; and the cell is in the same realm as the Worker,
    disabling can only raise the bar, and cannot guarantee there is no other way around it.
  - The fundamental fix is to move the cell into a separate child process: the child's inspector is isolated from node-repl-host. This requires rewriting node_repl's
    execution model (process startup cost, bridge communication, timeouts, cancellation, kernel reset), and is evaluated separately as a follow-up direction.
  - Until then, when adding capabilities built on the ledger (for example session capability labels), the impact must be assessed against this gap. The two keys of the session capability label
    have been assessed this way: what is affected is only the statistics signal ("Supplementary rules for BUA/CUA labels" in `session-features-header.md`).
- The cell can connect to the broker's socket itself and send requests with this call's token: this is a real call, and the record stands.
- If the cell obtains the address and token of the upstream browser broker from elsewhere (for example by reading the process's initial environment `/proc/self/environ`),
  it can bypass the proxy and call the browser directly. Then the call really happens but the ledger has no record, so it only under-records and never over-records; the impersonation of session information
  still exists on this path, and can only be solved by the upstream broker authenticating per call, which is outside the scope of this document.

## Verification

- Ledger: the token is valid only for this call; after the entry closes the same token is rejected; facts of different calls do not interfere.
- CUA broker: an unknown token and the old shared token are rejected; session information comes from the entry rather than the request; a subagent entry is rejected;
  the target app identity is recorded into the entry; the `context` sent by the Worker is ignored; requests with a valid token (including subagent rejection, runtime throw)
  record `computerUse`, and an unknown token does not.
- Browser proxy: the upstream receives the upstream token and the entry's session information; screenshots are recorded into the entry; when the upstream is not configured the original wording is returned;
  when the Worker disconnects the upstream connection is closed; an unknown token is rejected; `list`, `execute` (including upstream `ok: false`, upstream disconnect) record
  `browserUse`, and an unknown token does not.
- Result assembly: `run.cuaApp`, `run.browserScreenshotImageIndices` are ignored, and trusted keys take only facts; the
  `zcode/nodeReplBrowserUse`, `zcode/nodeReplComputerUse` written by the sandbox channel are deleted.
- Real Worker regression (`bundle-smoke.test.ts`): the cell impersonates a result through `worker_threads`, carrying `cuaApp`, screenshot indices,
  the `browserUse` / `computerUse` fields and the two session capability keys, and none of the four trusted keys appears in the tool result.
