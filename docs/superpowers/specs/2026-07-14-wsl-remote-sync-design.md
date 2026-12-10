# WSL remote sync entry design

> **Superseded (2026-10, ticket 14)**: the entry display conditions are superseded by the「旧入口」section of the [数据同步规格 (data sync spec)](../../remote/data-sync.md): the connection wizard, Header and sidebar project menu entries cover SSH, WSL and Docker remote tabs, resolving sourceServerId from workspace identity (old-format tabs that resolve nothing show no entry), usable only while the device is online; Web and phone remote control show no entry (those platforms cannot request a source-settings attachment). This document's「Docker 本轮不扩展入口」no longer holds. The write-permission preflight 15-second timeout is still valid, implemented in the data-sync dialog.

## Background

The existing Skill, MCP and Plugin remote sync was originally designed for SSH workspaces, with UI entries and copy named for SSH hosts. But desktop WSL workspaces already go through the unified `RemoteTarget` / `InitRemoteWorkspace` / remote service collection chain, and `skillSyncService`, `mcpSyncService`, `pluginSyncService` all come from the WSL remote host.

## Goals

- SSH and WSL workspaces show the same set of remote sync entries.
- The sync target stays the current remote runtime's user directories: `~/.spark/skills`, `~/.spark/cli/config.json`, `~/.spark/plugins`.
- Local workspaces show no remote sync entry.
- Docker gets no entry this round, avoiding widening plugin install and MCP environment compatibility risk into container scenarios.

## Design

Generalize the UI layer's `shouldShowSshRemoteSyncActions` into a remote sync capability check, allowing `remoteTarget.kind` to be `ssh` or `wsl`. The remote service wiring adds no branch, continuing to reuse the existing remote workspace services.

Target labels show by target type:

- SSH：`user@host:port · /remote/workspace`
- WSL：`WSL · distro · user · /remote/workspace`

Copy shifts from "SSH host" to "remote target / 远端目标", so WSL scenarios never see a wrong description. The MCP and Plugin environment notices keep explaining that things run in the remote environment after sync; under WSL, if a local MCP command or plugin depends on Windows-only capability, the status check exposes the unavailability, with no silent filtering at the sync entry layer.

## Write permission preflight

Before sync starts, the remote sync service runs a write preflight:

- Skills: check `~/.spark/skills`
- MCP: check `~/.spark/cli`
- Plugins: check `~/.spark/plugins` and `~/.spark/cli`

The preflight only does a `mkdir -p`-equivalent directory creation, writes one `.zcode-sync-preflight-*` temp file and deletes it immediately. It does no `chmod` / `chown`, avoiding changing WSL/SSH users' existing permission model. If the directory is owned by another user, the target path is a file, or the current remote user cannot write, the UI shows an error and stops the sync before exporting local resources.

The preflight is part of the sync lifecycle. After the start click it must enter the `preflighting` active state before the first remote RPC await, with a ref-level in-flight guard against rapid double clicks before React state commits. Both `preflighting` and `syncing` ban closing the dialog; after a preflight failure it returns to `selection`, never continuing export, import or plugin install.

The preflight remote RPC must have a bounded UI-side wait, defaulting to 15 seconds. On timeout the UI returns to `selection`, releases the in-flight guard and shows a localized error; if the underlying RPC returns late, it no longer advances this sync flow. The current service layer has no cancellation token, and the preflight only does a repeatable marker file write/delete, so this version first guarantees the UI main flow recovers, adding no remote runtime or new cancellation channel.

## Web remote-control boundary

The sync entry shows only on the desktop `desktop-continuous` surface. Phone Web remote control uses the shared-host attachment, where `baseServices` represents the current bridge host; when the current bridge is itself a WSL/SSH remote workspace host, `local*SyncService` and `remote*SyncService` may point at the same remote host, breaking the sync invariant "source is the desktop local user directory, destination is the current remote user directory".

So the current version hides the Skills/MCP/Plugins remote sync entries on the `web-remote-replayable` surface, never spinning up a separate Agent runtime, local host or new remote session for the phone end. If the product later requires phone-side sync, the desktop local source service must be explicitly injected through the existing host attachment, keeping the destination the current remote workspace service.

## Verification

- UI helper unit tests cover SSH and WSL showing the sync entry, local and Docker not.
- UI helper unit tests cover the Web remote surface hiding the sync entry, avoiding remote-to-itself sync.
- The connection-success directory page covers WSL showing the sync dropdown.
- The Skill sync target format covers the WSL label.
- Service unit tests cover remote write preflight success and unwritable target path failure.
- Sync dialog unit tests cover the `preflighting` close protection and the in-flight guard.
- Sync preflight helper unit tests cover timeout convergence, so a permanently pending remote RPC never deadlocks the dialog.
- Run `pnpm typecheck` and `pnpm lint`.
