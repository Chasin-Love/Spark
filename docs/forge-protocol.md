# Spark Protocol (current facts)

The Spark Protocol is the only Agent protocol among the App, the Host Process and `forge-cli`. The current chat main path uses the V4 conversation topic, authoritative projection and command inbox; the legacy session schema still kept in `packages/shared/src/forge-protocol/index.ts` only serves compatibility calls not yet deleted, and is not an entry point for new features.

## Core constraints

- The protocol entity is uniformly called `session`; the product-layer historical `taskId` equals `sessionId` on the chat main path.
- The CLI is the source of truth for the conversation. Message rows, run phase, queue, interaction requests, model config, usage, goal and control capabilities all come from `ConversationSnapshot`.
- The UI owns only purely local display state such as drafts, scrolling, focus and panel expansion, and must not maintain a second authoritative message or queue in the renderer.
- Desktop uses `desktop-continuous`, mobile remote control uses `web-remote-replayable`. The two profiles share the same CLI projection, but their recovery semantics must not spread into each other.
- Mobile `/remote` only attaches to an existing Host/CLI and does not create an independent Agent runtime.

## Transport topology

```text
Renderer
  │ MessagePort RPC
  ▼
Host Process
  │ stdio NDJSON
  ▼
forge-cli app-server
  ├─ command inbox
  ├─ ProductProjection reducer
  └─ conversation topic publisher
```

stdio NDJSON frames only on the LF byte `0x0a`; the written frame format is fixed as `JSON.stringify(message) + "\n"`. The reader may tolerate a trailing CRLF but must not trim or rewrite strings inside the frame.

## V4 read path

The client subscribes to the `conversation/<sessionId>` topic. The subscribe ACK itself does not embed a snapshot; the server then, by that
subscription's watermark, logEpoch and delivery profile, delivers an initial/recovery snapshot or continuous deltas:

```text
subscribe(topic, baseSeq, baseLogEpoch)
  ├─ base 可续接 ──> delta(fromSeq, toSeq]
  └─ base 失效   ──> snapshot + 后续 delta
```

`ConversationSnapshot` is the complete recoverable view, containing:

- session metadata and phase;
- `rows.window` message/tool/marker rows;
- `queue` and `inputRouting`;
- pending interactions；
- model, mode, thought, follow-up config;
- usage, goal, background work and control availability.

The client may only apply deltas continuously by seq. Duplicate or late frames are silently dropped; on a gap it resubscribes and converges via snapshot. Desktop continuous does not splice in mobile replayable's run-state recovery messages.

## V4 write path

All user intents are sent via `v4/command`. The envelope contains a stable `commandId`, `clientId`, `sessionId`,
an optional `baseRevision` / `baseLogEpoch`, the command type and payload. CAS commands require `baseRevision`,
and row-targeting commands also require `baseLogEpoch`; a retry must reuse the original `commandId`. The CLI uses the command inbox for idempotency,
epoch, CAS and product guard rulings.

The full current command set takes `packages/shared/src/forge-protocol-v4/command.ts` as the sole type source of truth; the main groups are as follows:

| Group         | Commands                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Session/input | `createSession`, `createSelectionSideSession`, `sendText`, `sendGoalCommand`, `renameSession`, `deleteSession`                       |
| Generation control | `stop`, `compact`, `retryTurn`, `editUserQuery`, `forkAssistant`                                                                     |
| File rewind   | `applyFileRewind`                                                                                                                    |
| Queue         | `sendQueuedNow`, `lockQueueItemEdit`, `editQueueItem`, `releaseQueueItemEdit`, `reorderQueueItem`, `deleteQueueItem`, `setAutoDrain` |
| Config        | `switchModelConfig`, `switchCollaborationMode`, `setFollowupMode`                                                                    |
| Goal/background work | `pauseGoal`, `resumeGoal`, `cancelBackgroundWork`                                                                                    |
| Blocking interaction | `resolveInteraction`, `snoozeInteractionAutoResolution`                                                                              |

`lockQueueItemEdit`, `releaseQueueItemEdit`, the attachment/config/`editorId` fields of `editQueueItem`, and the `mode`/`planEnabled` fields of `editUserQuery` belong to queue-frozen editing, see [Composer edit mode](ui/composer-edit-mode.md). `editQueueItem` does not require `baseRevision`; concurrency protection is carried by the edit lock.

`session/steer`, `session/rewind` and the standalone rewind command have been deleted. Guide input is ruled by `sendText` + `inputRouting`/follow-up mode; retry and edit use `retryTurn` and `editUserQuery` respectively; workspace file undo uses `applyFileRewind` and does not implicitly truncate session history.

ACK statuses are `accepted | rejected | stale | duplicate | noop | failed`. An ACK only represents the command ruling result; the final UI state must be based on the authoritative projection flowing back with `sourceCommandId`.

## sessions-index and workspace-config

Besides the conversation topic, V4 also provides two workspace-level conflated topics:

- `sessions-index/<workspaceId>`: a session list liveness summary; organizational state such as pin/archive/group/unread is still read from
  tasks-index and joined on the client.
- `workspace-config/<workspaceId>`: configOptions such as model/mode and the slash command catalog; it serves drafts and the
  toolbar catalog, and does not override the `snapshot.config` of an already-bound session.

Each owns its own seq/logEpoch/subscription recovery, and they must not share the conversation's watermark or let workspacePath
replace the remote workspaceIdentity.

## Queue semantics

The CLI runtime command queue is the only authoritative queue. While running, ordinary input and `/goal` are both decided at the CLI admission boundary by `inputRouting` to execute immediately, enqueue, guide, or require the user to handle the held queue. Desktop and mobile do not each maintain an accepted queue.

The UI may do brief optimistic display, but deleting, editing, send-now, reordering and auto-drain must all send the corresponding V4 command and wait for snapshot/delta convergence.

Input is written to the `session_input` lifecycle ledger before execution; it is used for promotion atomicity and cross-restart duplicate checks, and is not a durable queue that
auto-resumes execution after restart. On CLI restart, admitted input not yet promoted is explicitly turned into discarded, and the client can only
prompt the user to confirm a resend.

## Process and workspace isolation

One App can run multiple workspace windows; each window has its own independent Local Host, and remote connections are carried separately by the
Remote Host scoped to that window. All Hosts isolate workspaces by `workspaceKey = workspaceIdentity?.trim() || workspacePath`,
and each workspaceKey starts at most one chat CLI process:

```text
App
  └─ workspace window
      ├─ Local Host
      │  ├─ workspaceKey A ── forge-cli A
      │  └─ workspaceKey B ── forge-cli B
      └─ Remote Host(s)
          └─ remoteSessionId / attachment ── workspaceKey C ── forge-cli C
```

`workspacePath` is only for the filesystem and command cwd; identity, cache, queue, session binding and cross-process association must use workspaceKey. A remote workspace must pass `workspaceIdentity` and `remoteSessionId` all the way through.

## Provider config

The Host's `modelProviderService` is the provider registry config source; the CLI is the source of truth for the session's current model and run state.
The Host syncs the revisioned registry to the corresponding workspace CLI. The chat UI builds selectable models from the app/workspace config catalog,
and reads the current config from the conversation snapshot; the endpoint and API key do not enter the snapshot and are not re-sent with every input.
A draft may read the global last selection under that workspace as a create/warm-up seed, but it cannot override an existing session.

Switching config while running affects the next turn by default. Secrets do not enter the snapshot; a remote workspace also uses the same provider-registry command and does not depend on legacy config files.

## Compatibility turn-start event

The CLI-internal `TurnStarted.isFirstMessage` is only used for first-message attribution and is delivered via an independent V4 telemetry notification.
The mapper of the legacy `session/event` and `session/events` must remove that field and must not pass the internal field through as-is
to the legacy App's strict schema; otherwise, in a running session the summary, plugin reads and row subscriptions would fail validation as a whole page.
The mapping must not modify the original event; the internal durable facts and V4 telemetry still keep `true` / `false`, with the default staying unknown.
The legacy protocol's other fields, strict validation and the delivery semantics of the two deliveryKinds are unchanged.

The receiving side separately tolerates legacy senders: a CLI after 8172e49580 and before 148827e6dc puts that field as-is into
`turn.started` (for example an old CLI on a remote device). The App's `forgeTurnStartedEventPayloadSchema` therefore
declares `isFirstMessage` as an optional boolean and ignores it, avoiding the whole event being dropped (found by the 2026-11-17 mac E2E: Bot turn mix-up,
running-session summary and plugin session read failures). The current CLI still does not send it per the above; this compatibility does not change the sender-side rule.
Regression: the CLI `session-mapper-turn-payload.test.ts` bypasses the mapper and directly parses events with `true`/`false`/default values.

The regression must cover the first, later and default attribution, as well as event replay and both deliveryKinds; V4 telemetry continues to
verify that attribution enters only the independent admission and does not pollute the legacy started notification.

## Compatibility tool scheduling event

The legacy `session/event` path still receives `tool.updated(kind=scheduled)` emitted by the CLI.
Its optional `assistantMessageId` denotes the owning assistant message, and must pass the App's strict validation and be preserved;
legacy events without that field stay compatible. When present it must be a non-empty string, and other unknown fields are still rejected.
Both the full `input` and the `inputOmitted/inputRef=model_stream` scheduling payloads obey this contract.

The 60-turn Feishu long task of 2026-09-07 exposed the problem of the consumer-side schema missing this field: the CLI sent normally,
yet the Host dropped the whole scheduled event because of `Unrecognized key: assistantMessageId`.
This only fills in the existing compatibility field, adds no chat capability, and does not change the V4 projection, workspace isolation,
or the delivery and recovery boundaries of desktop-continuous or web-remote-replayable.

The regression must cover both deliveryKinds, both input forms, default-field compatibility and rejection of illegal/unknown fields.

## Change rules

- Before changing the protocol, first change the schema, pure functions and spec in `packages/shared/src/forge-protocol-v4/`.
- A protocol change must simultaneously verify the CLI reducer, Host transport, desktop continuous and mobile replayable.
- Copying session/task/stream/queue/snapshot business state in the UI, relay or Electron main is forbidden.
- The legacy `packages/shared/src/forge-protocol/index.ts` may only shrink its compatibility surface and must not take on new chat capabilities.
