# SSH Remote Workspace State Authority Boundary

> Current-facts document. The old Desktop Provider Registry snapshot push-down scheme has been retired; historical schemes and incident tracks are kept only in
> working-memory, old plans/specs and incident reviews.

## Core conclusion

Desktop-attached SSH/Docker/WSL only describes a connection and operation relationship; it does not mean the Desktop Environment extends to the remote side.
The Remote Environment where the executing Agent lives owns Provider Config, account facts, Credential Store, Registry and
ModelFactory.

```text
Desktop Environment                     Remote Environment
===================                     ==================
Desktop app-global settings             Remote Spark Built-in Config
Desktop OAuth / UI state                Remote Personal Provider Config
Local Provider Runtime                  Remote Account Provider Config
Local Registry                          Remote Credential Store
                                        Remote Registry
        |                                     |
        | remote settings/selection/task RPC  |
        +------------------------------------>|
                                              v
                                      Remote ModelFactory
                                              |
                                              v
                                      Remote model request
```

Desktop does not inject the following into a Remote Worker:

- The full Provider Registry or its serialized snapshot;
- Runtime Model or Provider/Model static config snapshots;
- Desktop Account Provider Config；
- Desktop API Key, JWT, Team Runtime Key or dynamic request Headers.

The old `workspace/updateProviderRegistry`, `ZCodeProviderRegistrySnapshot` and
`remoteWorkspaceProviderSync` no longer belong to the production protocol or runtime path.

## State ownership

| State | Authority location | How Desktop-attached remote reads it |
| -------------------------------------- | ----------------------- | ----------------------------------------- |
| Workspace files, Git, Terminal | Remote Environment | remote Service |
| Task, Session, Agent execution | Remote Environment | remote Service |
| Provider Settings View (remote runtime) | Remote Environment | remote `provider-settings` Facade |
| Desktop model settings page (app-global) | Desktop Environment | local `IProviderSettingsService` |
| Model Selection View (remote runtime) | Remote Environment | remote `model-selection` Facade |
| Provider Config / Registry | Remote Environment | Registry objects or snapshots are not transferred across Environments |
| Provider Credential / Request Auth | Remote Environment | not injected from the Desktop Credential Store |
| Desktop theme, window and local UI state | Desktop Environment | local Service |
| Desktop continuous / Mobile replayable | each side's existing delivery owner | unaffected by the Provider boundary change |

The remote workspace ServiceCollection the Renderer faces may mix local UI Services with remote business Services, but
mixing is only a Facade assembly style and does not change the fact ownership in the table above. A remote workspace's runtime, Session and model execution
must still use the target Environment's Provider Settings and Model Selection; the Desktop settings page's app-global
model config editing is an explicit exception: it only reads and writes the Desktop Local Environment, and never implicitly routes edit actions to the remote side.

## Sync inside an Environment

The Host and Core Worker of the same Environment each hold a Registry instance, and share that Environment's config facts:

```text
Environment Provider Sources
├─ Spark Built-in Config
├─ Personal Provider Config
└─ Account Provider Config
          |
          +-------------------+
          |                   |
          v                   v
     Host Registry       Worker Registry
          |                   |
     Settings/View       ModelFactory/Execution
```

The Host can use `provider/updateAccountConfig` to send this Environment's Secret-free Account Overlay to its own
Core Worker. That protocol only carries `revision + basedOnZCodeBuiltinRevision + ProviderConfigMap`, not API Keys,
JWTs or dynamic Headers. It is an inter-process consistency mechanism, not Desktop-to-remote Provider sync.

Both the Host's and Worker's Registries rebuild themselves after Source changes; the Registry View is not shared across processes. An already-created Active
Model keeps the facts frozen at creation, and a new View only affects Models created later.

## Startup and recovery

```text
Remote Host starts
      |
      v
read Remote Built-in / Personal / Account Sources
      |
      v
Remote Host Registry ready
      |
      +--> expose Provider Settings / Model Selection
      |
      v
Remote Worker starts and reads the same Environment's Sources
      |
      v
Remote Worker Registry ready -> create Session / Model
```

When the remote Provider Runtime is not ready, callers wait for the target Environment's own ready barrier. A Desktop Registry
snapshot must not be used as bootstrap, fallback or retry material. Remote reconnect and Worker generation change only rebuild the remote side's own Runtime, and do not trigger a local
Registry replay.

On disconnect, the RPC client must still reject all pending requests and clean up the old generation; this is a generic transport lifecycle
invariant, unrelated to the retired Provider sync feature.

## Config and credential Provisioning

Copying config or credentials into another Environment is an independent Provisioning product capability, not part of remote workspace runtime
attachment; for the current implementation and scope see `docs/remote/provider-provisioning.md`:

```text
Source Environment Config / Credential
                 |
                 | explicit provisioning
                 v
Target Environment Config / Credential Store
                 |
                 v
Target Sources publish change
                 |
                 v
Target Registry rebuilds itself
```

Provisioning must first write into the target Environment's formal Store, then let the target Registry rebuild. It cannot directly construct a Registry,
Model or Runtime Header, and cannot become an online dependency of every model request. Remote settings editing and remote login should likewise call the target
Environment's formal Service, rather than treating the Desktop Credential Store as the remote auth source. The current sync is an explicit
Local → Remote; current Provisioning triggers automatically after a local allowlist credential is saved or deleted successfully, and the next successful sync revokes the same-name remote allowlist credential with replace semantics, while non-allowlist credentials stay unchanged. During offline or sync failure, local deletion feedback must not be taken as proof that the remote side has revoked; see the current Provisioning spec above for details.

## Invariants

- `workspaceIdentity` expresses identity isolation, and `workspacePath` is only used for file and command execution.
- A Desktop remote attachment does not create a second Agent Runtime or a second accepted-input queue.
- Desktop `desktop-continuous` does not splice phone replayable recovery messages; phone
  `web-remote-replayable` does not bypass gap/snapshot recovery.
- Provider/Model static facts come only from the target Environment's Config and Registry.
- Dynamic request credentials do not enter Account Provider Config, the Registry View or Session persistence.
- The retired full-Registry writer provides no compatibility fallback.

## Related current designs

- `docs/working-memory/provider-refactor/design/environment/environment.md`
- `docs/working-memory/provider-refactor/design/registry/runtime.md`
- `docs/working-memory/provider-refactor/design/registry/configuration.md`
- `docs/remote/zcode-agent-remote-deployment.md`
- `docs/web-remote-control/web-remote-control-architecture.md`

## Settings page app config ownership (2026-09-16 fix A2)

Activating a remote workspace only changes workspace services, not the owner of Desktop settings. The settings page must load and save separately by consumer:

| Setting | Read/write owner | Reason |
| --------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium hardware acceleration, Windows tray, built-in browser certificate policy | base Local Host | Desktop Main reads only the local bootstrap config at startup |
| Data storage directory | base Local Host | the native picker returns a local path; the copy and the bootstrap pointer must be on the same machine |
| Integrated terminal Shell selection | base Local Host | candidates are enumerated by the local systemService; local shell paths must not be written to Source |
| HTTP proxy, No Proxy, custom CA path | base Local Host | startup config of the desktop renderer, built-in browser and local subprocesses; does not implicitly configure another Environment |
| Terminal profile inheritance, terminal font | current workspace Environment | read when the target terminalService creates the PTY |
| Task auto-archive switch and days | current workspace Environment | executed by the target taskService that owns the tasks |
| Workspace memory switch | the device selected on the memory page | local reads/writes base Local Host, remote reads/writes the source-settings attachment; only affects newly created root Runtimes, the two sides' switches are not synced. See [memory settings](remote/memory-settings.md) |
| Skills/MCP/Plugins/Commands/Hooks/Subagents | the device selected in the Scope menu (`settings-scope`) | the menu groups by device: local 「用户」 (User) → base Local Host; remote device 「用户」 (User) → that device's source-settings attachment (no need to open the project); project → resolved by the project's own config-dedicated service. The default selection is the 「用户」 (User) of the device the current workspace is on; when the selected device is offline it fails closed without falling back to local. See [data sync](remote/data-sync.md) 「Scope 菜单按设备分组」 |

```text
Desktop settings page (may open in a remote tab)
  ├─ app settings read/save ──> base Local Host ──> local setting.json ──> Main cold start
  └─ runtime settings read/save ──> workspace Source ──> Source setting.json ──> target services
native picker ── local directory ──> Local Host.updateDataBaseDir ──> save pointer after local copy succeeds
```

- The first mis-wiring fixed was SettingsPage; the remote ServiceCollection is not modified, and the settings page Provider is not switched wholesale.
- Local and Source loading are independent of each other; after unload or target switch, old read results are ignored, preventing an old Source from overwriting the new page.
- Write/copy failures keep propagating to the existing feedback, without updating success state, falling back to the other side, or adding retries.
- Fields previously written to Source by mistake are not auto-migrated or deleted: a field name cannot tell whether the remote user configured it intentionally.
- Desktop local flows reuse the same base service. Web/phone keep the existing base services and platform visibility; no new Host, connection or Agent is created, and continuous/replayable, queue, snapshot or login state is unchanged.
- Verification: real SettingsPage callbacks with separated local/remote doubles; a single SSH case verifying local save, Source not polluted, Source auto-archive control, native directory migration and Electron cold restart. Windows Shell/tray are covered by contract tests and cannot be equated with Windows real-machine verification.
