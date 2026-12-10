# Message Flow (current facts)

## Main chain

```text
ConversationComposer / SessionPane
  │ createSession | sendText | other V4 command
  ▼
agentConversationTransport
  ▼
Host: sendConversationCommandV4
  ▼
the forge-cli for the workspaceKey
  ├─ command inbox arbitration
  ├─ core execution
  └─ ProductProjection update
       │ snapshot / delta
       ▼
SessionDataLayer
  ▼
ConversationProjectionStore
  ▼
ConversationTimeline / Composer / StatusPanel
```

The UI does not call the old `sendPrompt()` to build chat state, nor assemble messages from legacy task events. `IForgeTaskService` may still serve lists, metadata or transitional compatibility surfaces, but it is not the source of truth for V4 conversation content.

## Input timing

```text
UI          Host             CLI inbox        Core/Projection
 | command   |                  |                    |
 |---------->| forward          |                    |
 |           |----------------->| validate/CAS       |
 |           |<-----------------| ACK                |
 |<----------|                  |                    |
 |           |                  |----execute-------->|
 |           |                  |<---events----------|
 |<========== snapshot/delta from conversation topic |
```

ACK and projection are two different semantics: ACK answers "was the command accepted/rejected", projection answers "what is the product state now". The UI must ultimately converge on the latter.

## Multi-end delivery

- Desktop: `desktop-continuous`, subscribing to the live topic directly; after a disconnect it resumes by seq.
- Phone remote control: `web-remote-replayable`, subscribing to the same Host/CLI through a shared-host attachment, keeping gap/snapshot recovery.
- relay and Electron main only do authentication, pairing, heartbeat, frame passthrough and attachment scheduling; they do not own conversation state.

```text
mobile /remote
  -> relay
  -> Electron main
  -> existing Host attachment
  -> existing workspace CLI
```

## SSH Remote Source routing

An SSH remote workspace is routed by the registry inside the window's single Host; Main only forwards connection control requests and ports, without changing the V4 conversation fact chain:

```text
remoteSessionId A -- attachment A --┐
                                    ├-> Window Host / RemoteConnectionRegistry
remoteSessionId B -- attachment B --┘
                                    -> the one SSH connection / forge-server for the remoteHostKey
                                    -> the independent CLI/runtime for workspaceKey A/B
```

Each attachment carries its own `attachmentId` and a trusted `clientMode`. A renderer reload only replaces the corresponding
desktop attachment; `DetachServicePort` only releases one logical workspace's RPC/subscription, without destroying the window Host or an SSH connection still in use,
and without bringing phone replayable restore semantics into the desktop continuous chain.

## Key entries

| Layer               | Current entry                                                              |
| ------------------- | -------------------------------------------------------------------------- |
| UI pane             | `packages/ui/src/v4/SessionPane.tsx`                                       |
| UI transport        | `packages/ui/src/v4/agentConversationTransport.ts`                         |
| UI projection       | `packages/ui/src/v4/sessionDataLayer.ts`、`packages/ui/src/v4/conversationProjectionStore.ts` |
| Host service        | `packages/services/src/spark-agent/forgeAgentService.ts`                   |
| V4 schema           | `packages/shared/src/forge-protocol-v4/`                                   |
| CLI gateway/reducer | `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/`                 |
| Desktop host        | `packages/desktop/src/host/index.ts`                                       |
