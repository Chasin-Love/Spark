# Remote Target Abstraction

## Background

The remote chain's core implementation has long not been SSH-specific:

- `packages/server/src/remote/connect.ts` only depends on `IRemoteBackend`
- deploy / stdio handshake / RPC proxy are all reusable

What used to tie the capability to SSH was the desktop → main → host entry-protocol layer:

- shared types used `SSHConnectOptions`
- the old remote Host init payload used `sshOptions`
- the host directly newed `SSHBackend` in the entry branch

This meant every new remote form (WSL, Docker) required copying a whole `ConnectWSL` / `InitWSL` / `setupWSLConnection` set.

## This Change

Three steps are now complete:

- Phase 0: unified connection contract, without changing the deploy / handshake main flow
- Phase 1: connect the WSL / Docker backends to the unified target
- Phase 2: connect platform probing and the unified remote connection UI to the desktop / web entries

### Unified target

The shared layer adds a `RemoteTarget` discriminated union:

- `kind: "ssh"`
- `kind: "wsl"`
- `kind: "docker"`

`IPlatformService.connectRemote()`, `PlatformChannels.ConnectRemote` and the Main→Window Host
`ConnectRemoteWorkspace` payload all uniformly pass `target`. After R1, Main only thinly forwards the request, and the
`RemoteConnectionRegistry` in the Window Host holds connection reuse and the logical session lifecycle.

### backend factory

`packages/server/src/remote/create-backend.ts` turns a `RemoteTarget` into an `IRemoteBackend`:

- SSH: create an `SSHBackend` after reading the private key
- WSL: create a `WSLBackend`
- Docker: create a `DockerBackend`

This way the Window Host's control layer no longer cares about the concrete transport, and only:

1. receives `ConnectRemoteWorkspace { requestId, target }`
2. calls `createRemoteBackend(target)`
3. hands it to `connectRemote()`
4. allocates a `remoteSessionId` and exposes a scoped attachment that strictly validates identity/path

### Platform Probing and Unified UI

`IPlatformService` gains three kinds of host capability:

- `isDockerAvailable()`
- `listWSLDistros()`
- `listDockerContainers()`

Desktop dynamically calls the probing functions of `@spark/server/remote` through the main process; the Web side keeps empty implementations.

The UI entry no longer splits into `SSHDialog` / `WSLDialog` / `DockerDialog`; it is unified into one remote connection dialog:

- always show SSH
- show WSL only on Windows desktop
- show Docker only when the local Docker daemon is available

This way, adding a transport only requires the entry layer to add:

1. a shared target type
2. a backend factory branch
3. a platform-probing capability
4. one mode in the unified dialog

## Result

- the existing SSH path keeps working
- WSL can reuse the same deploy / handshake / RPC chain, with no new host/main protocol
- Docker can reuse the same deploy / handshake / RPC chain, with no new host/main protocol
- remote entry naming is no longer bound to a concrete transport

## Current State

- `kind: "ssh"`: usable
- `kind: "wsl"`: usable, preferring direct file copy via `\\wsl.localhost\` / `\\wsl$\`; falls back to shell streaming upload when unavailable
- `kind: "docker"`: usable, writing directly to local containers via `docker exec` + stdin streaming; uploaded files are created by the container's current user, avoiding ownership mismatch on later replacement
- desktop UI: can already pick SSH / WSL / Docker from the unified remote dialog
- web UI: keeps only SSH; WSL / Docker probing capabilities are empty implementations and their entries are not shown

## Follow-up Suggestions

1. Keep and verify "Docker via SSH" does not regress
2. Add finer e2e coverage for the remote dialog (WSL/Docker tab switching, container selection)
3. Add more backend capabilities as needed (e.g. Docker all containers / WSL default distro metadata)
