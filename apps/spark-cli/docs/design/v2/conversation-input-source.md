# Conversation Input Source (ConversationInputSource)

A user message can carry a structured source `source`. The UI uses it to show "From plugin X" and "From session ...".
The default means the user typed it personally. The source is a fact written by a trusted caller; the CLI does not infer it from the body text and does not let the model set it.

This document is the CLI's full contract for the source. The protocol shape is in
`packages/shared/src/zcode-protocol-v4/input-intent.ts`（`conversationInputSourceSchema`），
The CLI internal shape is in `packages/contracts/src/interfaces/session.port.ts` (`TurnInputSourceMetadata`),
and the two must be consistent.

## 1. Source Kinds

| kind        | Fields                                      | Set by                                                                                                             |
| ----------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pluginUi`  | `pluginId`, `toolCallId`                    | The plugin UI sends on the user's behalf via `ui/message`                                                          |
| `genUi`     | `path`, `title?`                            | An interactive view sends on the user's behalf                                                                     |
| `session`   | `sessionId`, `title?` (`title` is legacy read-only data) | App Host: injected as the calling session by app-control when the model sends across sessions |
| `extension` | `pluginId`                                  | App Host: the extension gateway sends on behalf of a plugin ([Extension host section 17.8](../../../../../docs/plugins/extension-host.md#178-visible-attribution-and-auditing)) |

- Each is a strict object: one extra field or one missing required field, and the whole command is rejected as `proto.invalidPayload`.
- `extension.pluginId` is a non-empty string, with the same value rules as `pluginUi.pluginId`. It comes from the extension process's self-report and is only for display and attribution, not a basis for authorization (extension host section 7.3).

## 2. Entry Points

| Command                         | Field    | Notes                                    |
| ------------------------------- | -------- | ---------------------------------------- |
| `sendText`                      | `source` | All sources                              |
| `createSession.firstInput`      | `source` | All sources; the same first-send write path as `sendText` |
| `editUserQuery` / `retryTurn`   | -        | Inherits the source of the original intent being edited or retried |
| `sendQueuedNow`                 | -        | Inherits the source of the original queue item |
| `createSelectionSideSession` etc. | -      | Carries no source                        |

## 3. Who Can Set It

```text
Model / tool ──► session control tool (cli_* / app_*) ──► strict input, no source field
                                               └─ App facade fixes {kind:"session"}
Extension ctx.sessions.* ──► Window Host extension gateway ──► injects {kind:"extension", pluginId}
Renderer process / phone ────► Host ──► sendText (pluginUi / genUi)
                         │
                         ▼  V4 command (stdio, the only peer is the Host)
                       CLI: reads source only from the command payload, writes it as is into the canonical intent
```

- Only the App Host on the V4 command channel can set the source. The CLI's stdio peer is only the Host, and the CLI no longer distinguishes the callers inside the Host.
- The model and tools cannot set the source:
  - The model input of the session control tools is a strict schema with no `source` field, and an extra one is rejected;
  - The CLI runtime, tool execution and model output do not construct a source;
  - The CLI does not infer a source from the body text.
- App-side requirement (owned by the extension host P3c App step): `extension` can only be injected by the extension gateway. The Host must reject `sendText` / `createSession` carrying an `extension` source sent from the renderer process and the phone. The CLI cannot validate this item for the Host.

## 4. Persistence

The source is written together with the canonical input intent, with no table structure change and no migration needed:

- Input that starts executing: the user message `metadata.conversationInputIntent.source` (the full fact, validated against the schema on read) and `metadata.inputIntent.source` (the old seed). Both are in the `data` column (JSON text) of the `message` table of the CLI session database.
- Queued input: the session input ledger `payload.conversationInputIntent.source`, in the `payload` column (JSON text) of the `session_input` table. The queue itself is not kept across processes (discarded on restart, with a trace left).
- Cold recovery reads the source back from `conversationInputIntent`.
- **Approval (user, 2026-11-05)**: the `extension` source will be written into the JSON of the two columns above as a new value. The table structure does not change, and the user approved it. After that, any database change (table structure, migration, writing a new kind of data into an existing database) must first get the user's manual approval.

## 5. Projection

- The `userInput` row carries `source`; `queue.items[]` carries `source`.
- Live and cold recovery produce the same source. Desktop and phone read the same rows.
- UI copy ("From plugin X") belongs to the App, not the CLI.

## 6. Idempotency

The request identity of app-control commands (commandId prefix `app-control-`; the model's cross-session tool and extension writes share this facade)
includes the source (`requestIdentity` in `command-inbox.ts`):

- Retrying the same `commandId` with the same source: `duplicate`, producing only one message.
- The same `commandId` with a different `pluginId`: `proto.commandConflict`.
- The display title of a `session` source does not take part in identity (existing rule).

## 7. Capability Flag

`runtime/capabilities` returns `extensionInputSource: true`.

Before the App sends a command carrying an `extension` source, it must first confirm the capability flag (`SparkAgent.supportsExtensionInputSource`). Without the capability flag, app-control reports `unavailable`: it does not send, and does not strip the source and send. The reason is that the old CLI behaves differently at the two entries:

| Entry                             | Behavior of the old CLI                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `sendText.source`                 | `discriminatedUnion` does not recognize `extension`, and the whole command is `proto.invalidPayload`. The failure is visible, but the reason is unclear. |
| `createSession.firstInput.source` | `firstInput` is a non-strict `z.object`, and `parseCommandEnvelope` silently strips `source`. The session and the first message are created as usual, and the message has no source. This is a silent degradation. |

## 8. Compatibility: Old App Reads a New Source

```text
Write: new App ──(capability flag)──► new CLI ──► persists intent.source = extension
                                         │
Fallback: reinstall the old App ──► old CLI cold recovery ──────┘
        Old CLI: conversationInputIntentSchema does not recognize extension → the full fact fails as a whole
              → falls back to the metadata.inputIntent seed (not validated) → source enters the userInput row as is
        Old App:
          With per-row degradation (since 2026-11-04, 04-sync rule 13) → this row becomes an unreadable placeholder row, other rows are normal
          Without per-row degradation → the whole snapshot is rejected → fault.subscription.contentRejected, the session cannot be opened
```

- By default there is no running version skew: the local CLI is packaged with the App; the remote Source Server by default only promises the same version (`minCompatibleVersion` defaults to the product version, see [R3 remote architecture](../../../../../docs/architecture/r3-source-server-remote-architecture.md)); phone pages are published in directories by `app_version` ([Remote v4 static deployment](../../../../../docs/web-remote-control/remote-v4-static-deployment.md)).
- For per-row degradation see [04-sync rule 13](../../../../../docs/v4-refactor/04-sync-and-recovery.md).
- Skew only appears on fallback: the user reinstalls the old App, and the old CLI bundled with the old App reads history written by the new CLI.
- Results by location:

| Location                      | Old App (with per-row degradation)                     | Older App (without per-row degradation) |
| ----------------------------- | ------------------------------------------------------ | ------------------------------ |
| row in snapshot `rows.window` | This row becomes a placeholder row, body not shown     | The whole snapshot is rejected, session cannot be opened |
| row in delta                  | This frame is rejected, after a forced snapshot same as above | Same as left, then fails as a whole |
| `rows/range` history backfill | This row becomes a placeholder row                     | The whole page is rejected |
| `queue.items[]` (zone A, strict) | The whole snapshot is rejected; it will not appear after fallback (the queue is not kept across processes) | Same as left |

- The existing negotiation mode does not apply: `hostCapabilities` (the CLI decides what to publish by the Host declaration) can only constrain the new CLI; on fallback it is the old CLI that reads the data, and the new CLI is not present. So no new negotiation mechanism is added.
- **Decision (user, 2026-11-05): do not handle fallback.** Known consequence: after reinstalling the old App, messages carrying a plugin source show as placeholder rows in an App with per-row degradation; an even older App cannot open these sessions. Reason: it only appears on fallback, and there is no version skew while running.
- Mitigation considered but not adopted: the new CLI writes the `extension` source only into the validated `conversationInputIntent` and not into the old seed `inputIntent`, so when the old CLI falls back to the seed the message displays normally, just without a source mark. The cost is an asymmetry in the persistence format. Re-evaluate when fallback needs to be supported later.

## 9. Tests

- `packages/bootstrap/tests/v4-extension-input-source.test.ts`: capability flag; `createSession.firstInput.source` and `sendText.source` are stored, and enter queued items and the `userInput` row; cold recovery keeps the source; an illegal source is rejected; the read results of the old App and old CLI are reproduced with the baseline schema.
- `packages/bootstrap/tests/command-inbox.test.ts`: retry of the same request and `pluginId` conflict.
- `packages/core/tests/session-control/tools.test.ts`: the session control tools do not expose `source` to the model, and a call carrying `source` is rejected.
