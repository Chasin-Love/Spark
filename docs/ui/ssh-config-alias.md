# SSH Config Alias

## Goal

Support directly picking a local `ssh config` `Host alias` in the SSH connect dialog, reducing the cost of filling `host/port/user/privateKey` by hand.

## Behavior

- SSH mode gains an `SSH Config Alias` dropdown, lazily loading candidates on demand.
- Picking an alias auto-fills:
  - `HostName -> host`
  - `Port -> port`
  - `User -> username`
  - `IdentityFile -> privateKeyPath`
- When the alias contains `IdentityFile`, the auth method switches to `privateKey` automatically.
- Later manual edits to key SSH fields (host/port/username/privateKey) clear the "alias selected" state, avoiding misleading.
- An SSH remote workspace built through an alias writes the alias into the remote target snapshot as non-sensitive connection metadata.
- When an alias first identifies a Source device, the alias becomes the device's default name; devices that already exist or were manually renamed are not overwritten by later handshakes.
- In the left task list and the chat area header, an SSH remote workspace carrying an alias shows its title as `<workspaceName> [SSH: <alias>]`, for example `root [SSH: linux-arm64]`; without an alias, or for history records without one, the original workspace name / original host auxiliary info stays.
- The Web side returns an empty list in non-remote-control scenarios, keeping compatibility.

## Implementation Notes

- The parsing capability sinks into `packages/services/src/system/sshConfigAlias.ts`; desktop main only forwards through the platform channel.
- Supports `Include` expansion and single-alias filtering (excluding `*`/wildcard/negated pattern/multi-pattern Host lines).
- Prefers `ssh -G` for the final config, with guard policies:
  - single-alias timeout (1.5s)
  - concurrency cap (3)
  - alias count cap (200)
  - cache TTL (30s)
  - failure isolation and fallback to local parse results
- `SSHConnectOptions` / `SSHRemoteTargetSnapshot` hold an optional `sshConfigAlias` field; that field does not join the workspace identity computation, avoiding a renamed alias or a changed alias for the same target wrongly splitting one remote workspace.
- The Source device default name reads the alias only when the first handshake creates the record; the alias still does not join device identity, Profile dedup or workspace identity.
- Disconnect recovery, reconnect failure records and tab persistence keep using `workspaceIdentity?.trim() || workspacePath` as the isolation key; the alias is only for UI display.
- Compatible with macOS / Linux / Windows:
  - the config entry uniformly resolves `~/.ssh/config` from `os.homedir()`
  - Windows additionally probes common OpenSSH/Git `ssh.exe` paths
  - with no `ssh` executable, it automatically falls back to local parsing
