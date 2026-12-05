# Remote Workspace Session in a Workspace Window (current facts)

A remote workspace opens as a logical session/tab inside the current workspace window, without creating a BrowserWindow per workspace;
local and remote scopes are uniformly hosted by that window's single Window Host. SSH shares in-Host connections by `remoteHostKey`, WSL shares in-Host connections by
`normalized(distro,user)`; Docker/Server use dedicated connections but create no extra Host PID.

```text
Workspace Window
  └─ Window Host (single PID)
      ├─ LocalSource -> local workspaceKey -> local zcode-cli
      └─ RemoteConnectionRegistry
          ├─ shared SSH connection (remoteHostKey)
          │  ├─ remoteSessionId A -> ssh workspaceKey A
          │  └─ remoteSessionId B -> ssh workspaceKey B
          ├─ shared WSL connection (normalized distro/user)
          │  ├─ remoteSessionId C -> wsl workspaceKey C
          │  └─ remoteSessionId D -> wsl workspaceKey D
          ├─ dedicated Docker connection -> docker workspaceKey
          └─ dedicated Server connection -> server workspaceKey
```

## Identity and routing

- `workspaceIdentity` is the isolation identity; `workspacePath` is the real path in the target environment.
- session, tab, CLI, caches, queues, history and remote-control keys use
  `workspaceKey = workspaceIdentity?.trim() || workspacePath`。
- File operations and command cwd use `workspacePath`.
- A remote workspace must pass the uniformly constructed `workspaceIdentity`; remote control must also pass `remoteSessionId`.
- The renderer picks the workspace scope through the workspace service resolver; it must not match by path alone.

## Lifecycle

```text
select/connect remote workspace
  -> establish remote workspace scope
  -> register workspaceIdentity + remoteSessionId
  -> Main forwards request to the window Host
  -> Window Host allocates remoteSessionId and resolves/creates connection
  -> Window Host creates identity-validated scoped attachment
  -> pane subscribes session projection
  -> mobile may attach to the same Host/CLI
```

Closing a pane or switching workspaces must not kill other workspaces' CLIs by mistake; closing a single attachment does not destroy the Window Host or connections still in use.
When a WSL logical session closes, the corresponding runtime is released by workspace generation, with a 60-second idle TTL kept after the last owner disappears;
Docker/Server dedicated connections are reclaimed with the logical session lifecycle. Main/relay only do connection requests, port and attachment
scheduling, without copying remote session state.

## Regression boundaries

- Same path with different remote identities must be isolated.
- desktop continuous and mobile replayable must connect to the same workspace CLI.
- After switching workspaces, file/terminal cwd uses the new `workspacePath`, and caches and sessions are isolated by workspaceKey.
- The phone side must not start its own Host or Agent runtime; it can only attach to the existing scopes of the desktop window's single Window Host.
- The Window Host registry is not shared across BrowserWindows, keeping identity, ports and fault domains from crossing window boundaries.
