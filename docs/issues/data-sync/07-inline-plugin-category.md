# 07: inline plugin category

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** the data sync dialog gains a "plugins" category and a corresponding overview row; this ticket covers inline plugins first, i.e. the plugin directories registered in the local `plugins.dirs`.

- Align by `name@inline`, comparing the Plugin Manifest version and the directory content hash.
- Create: write to the remote `~/.spark/plugins` and register it in the remote `plugins.dirs`.
- Update: atomically replace the plugin directory, keeping the remote `data/`, enabled state and options.
- After pushing, the remote skills, commands, MCP and plugin management lists refresh immediately.

**Blocked by:** [04: Tracer: data sync page and skill push](04-data-sync-page-skill-push.md)

## Acceptance criteria

- [x] The plugin sync service extends in the unified shape; an inline plugin's `list` returns pluginId, Plugin Manifest version, a lightweight signature, enabled state, and whether it can sync with the reason.
- [x] The alignment key is `name@inline` (lowercased); the directory name only denotes location and is not used for alignment.
- [x] `data/` is excluded on export. On update, stage first, then swap by rename with a backup kept; the target side's `data/`, enabled state and options stay unchanged.
- [x] If a same-named plugin in the remote `plugins.dirs` points to a directory outside the remote `~/.spark/plugins` (for example a development checkout), that item cannot be updated, with the reason stated.
- [x] On create, only the safe subset of options is synced: configured, non-sensitive, non-file/directory-typed values whose types match the remote schema; enabled state follows the general rules.
- [x] When the plugin directory contains symlinks or exceeds the 50MB limit, the item shows as not syncable, with the reason written.
- [x] When writing the remote `plugins.dirs` fails, roll back the already-written directory.
- [x] After pushing, reuse the existing refresh logic: refresh skills, slash commands, MCP in turn, and send the plugin management notification.
- [x] Chinese and English copy both complete.
- [x] Write tests first, then change code.

## Verification

- Seam 1: update when the version is newer, show a diff when content differs, keep `data/` / enabled state / options after update, external directories not updatable, symlinks and oversize, rollback on config write failure.
- Seam 2: the plugin category's row states, version change display and not-syncable reasons.
- Seam 3: push an inline plugin and assert the plugin directory and `plugins.dirs` on the remote; change the local version and push again, asserting the remote finished the update with `data/` unchanged.
