# 11: hook category

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** the user can push local User-level hooks to the remote in the data sync dialog, and see the hooks row in the overview.

- Each hook definition is one item, and the row shows the event, matcher and full command, so the user knows exactly what will run on the remote.
- Pushing only merges the selected definitions into the remote config; other existing hooks and other config on the remote stay unchanged.
- The remote's hook master switch is only ever turned on, never off.

**Blocked by:** [01: config.json write hardening](01-harden-user-config-writers.md), [09: subagent category and new sync channel](09-subagent-category-sync-channel.md)

```text
alignment key = event + matcher + type + command (process type adds args, command type adds shell)
content hash = the normalized result of the remaining fields (timeout, async, status copy, passthrough fields); enabled does not participate
differing only in enabled → synced; create carries the source enabled, overwrite keeps the target enabled
changed command → treated as a new item
```

## Acceptance criteria

- [x] Implement the hooks category in the sync channel added by 09.
- [x] Only read `hooks` from the user-level `config.json`; read-only sources in `~/.agents/settings.json` and `~/.claude/settings.json` are not listed.
- [x] The alignment key and content hash follow the rules above; when the key matches but content differs, show "differs · content differs".
- [x] Each definition's `enabled` follows the general enabled-state rule: it does not join the content hash; create carries the source `enabled`; overwrite replaces the other fields with the source's and keeps the target's `enabled`.
- [x] Writes only merge into the group with the same matcher under `events[event]`; other hooks, other matcher groups and other config fields stay as they are. Reuse the strict read and atomic write hardened in 01, never the settings page save API.
- [x] Root-level `enabled`: only turns the target on when the source is on, never turns the target from on to off.
- [x] The row description shows the full command; per the design, no warning box shows.
- [x] Workspace trust records are not synced.
- [x] Chinese and English copy are both complete.
- [x] Tests added before code changes.

## Verification

- Seam 1: merge by matcher group, keep other fields, root-level `enabled` only turns on never off, a changed command becomes a new item, differing only in `enabled` counts as synced and overwrite leaves the target `enabled` unchanged, read-only sources not listed, corrupted config refused on write.
- Seam 3: push one PostToolUse hook, assert the merge result in the remote config, and confirm the remote's original hooks are still there.

## Comments

- 2026-10-16 known limitation (decisions.md item 22): the root-level `enabled` only turns on the remote master switch when this push has a write item; when all definitions match, the dialog cannot turn it on. Written into the spec's "Further Notes · known limitations"; no new UI.
