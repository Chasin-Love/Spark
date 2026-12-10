# CLI Loading Boundaries of the Visualize Skill

## Behavior

The built-in `visualize@spark-plugins-official` provides interactive views inside conversations, and plain terminals have no corresponding host.
The plugin stays built-in but is off by default. On the first read of an old config after upgrade, any saved visualize enabled value is uniformly changed to
`false`, and `plugins.visualizeDefaultOffMigrated: true` is written in the same config file. The origin of an old value cannot be distinguished,
so this migration covers both past default-on and manual-on. After the migration, the user can re-enable it, and later starts keep the new value.

```text
Read user / project config → not migrated and has the old switch → re-read inside the file lock → atomically save false + completion marker
                   → write / lock failure → warn + close this layer in memory → continue merging and startup
                   → already migrated     → keep the saved value
User re-enables    → same file lock      → atomically save true + completion marker → later starts stay enabled
```

The config file is the only data source for the switch and migration marker; no UI switch or independent state store is added. The migration only handles the user,
ancestor project and explicit project configs read in this load; unopened projects migrate on their first read, with no disk scan. Configs without the old switch are not rewritten,
keeping default-off; the switch write path also writes the completion marker, so a new user's first enable is not mistaken for an old config being closed.
Each config layer migrates independently, and the existing workspace > user priority is unchanged. Concurrent migrations, re-enables and other config writes
share the file lock, re-read inside it, and the migration marker and switch land on disk atomically; a failed migration write or file lock is not recorded as success, only one warn with the config path and error code is emitted;
in this load the failed config layer's visualize is treated as off, then joins the existing priority merge, without blocking App assembly or plugin and skill queries.
A higher layer that has re-enabled and CLI overrides stay effective; once the disk is writable again, the next load retries the migration.
Config sources are read and discovered only once; with nothing to migrate it merges directly, with pending items it re-checks only that file inside the file lock,
updating that layer with the switch observed in the lock. Config diagnostics are emitted once at the final merge entry.
The migration completes before plugin discovery and new-session / cold-resume session assembly; desktop, phone and remote share the same executor entry.
Already running sessions still take effect at their original reload timing; historical prompts, render capabilities and control states are not rewritten.

Non-`--stdio` entries (TUI, `-p` / `--prompt` / `--target`, `skills list/inspect`) do not inject
this plugin's skill root by default; the model-visible skill catalog and Skill body loading use the same discovery result.
Even when `-p` uses `--surface desktop` to simulate a presentation surface, the skill is not enabled automatically.

The `--stdio` protocol entry passes `includeVisualize: true` explicitly when creating the App and scanning draft skill directories.
This is a bootstrap-internal assembly option, not user config, an env var or a protocol request field; it defaults to off.
It is independent of the Desktop context's presentation surface rollout; it only lets the protocol side load an already-enabled plugin and does not auto-enable it.
After the user disables the plugin, disables the skill or uninstalls the built-in plugin, it stays unloadable; this option is not allowed to override user config.

## Single Discovery Chain

```text
plain CLI ── includeVisualize default ──┐
                                        ├─ official plugin skill-root filter → skill discovery / Skill loading
protocol host ─ includeVisualize=true ───┘                       ├─ main session catalog
                                                                 └─ workflow child inherits
protocol draft directory ─ includeVisualize=true → same filter rule → referenced directory
```

Filter only by official plugin identity, keeping same-name skills of other plugins and user/project customizations.
Plugin market catalog, cache seed and install records are unchanged; `plugins list` can still manage this plugin.
Filtering completes when the App resolves plugin skill roots at startup; the main session and workflow child share the same result;
plain subagents keep inheriting the parent session's skill port. Resumed sessions are re-assembled per the current startup entry the same way.

Desktop local and attached SSH/WSL/Docker workspaces keep using the stdio protocol; phone `/remote`
reuses the same shared host. This change does not touch workspace identity, owner/lease, queues, event streams,
snapshots or resume logic; the desktop continuous vs phone replayable boundary stays unchanged.

## Verification

- When off by default or explicitly, the formal skill catalog has no built-in visualize, and loading by name or qualified name both report nonexistent.
- With the plugin off by default, the protocol entry also discovers no skill and injects no Gen UI context; when explicitly enabled it can be discovered and the full skill read.
- Main session startup and workflow child share the filtered root; other built-in skills stay usable.
- With the plugin enabled, protocol App assembly and draft directories both keep visualize; same-name skills in plain projects are unaffected.
- Build the real CLI and verify non-stdio list/inspect and stdio skill catalog requests.
- Renderer interaction and protocol schema are unchanged; loading boundaries are verified with CLI/protocol integration, no new UI E2E.
- Pre-upgrade user-level and project-level `true` are each closed once; re-enabling followed by repeated loads and concurrent starts does not close it again.
- Missing config creates no file; the migration keeps other plugins and unknown fields; a write failure produces no completion marker.

- Under a read-only project directory, skill discovery succeeds with visualize off and the original file unchanged; lock timeout and atomic write failure degrade the same way.
- Degradation only affects the failed config layer; higher-priority migrated configs and CLI overrides stay effective.
- Without migration, each config file loads only once, and config diagnostics are recorded once per call.
