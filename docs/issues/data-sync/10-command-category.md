# 10: Command category

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** The user can push local User-level custom commands to the remote from the data sync dialog, and see a commands row in the overview.

- Local sources include `~/.spark/commands` and `~/.agents/commands`, merged together with `.spark` winning on name conflicts. Results are written to the remote `~/.spark/commands`.
- Commands are aligned by relative path (for example `/git/commit`), pushed as the original files, with the subdirectory structure unchanged.
- A command disabled locally stays disabled after being pushed to the remote; when updating an existing command, the remote enabled state is preserved.
- When a same-named remote command lives in `~/.agents/commands`, that item cannot sync, with the reason stated.

**Blocked by:** [01: config.json write hardening](01-harden-user-config-writers.md), [09: subagent category and new sync channel](09-subagent-category-sync-channel.md)

## Acceptance criteria

- [x] Implement the commands category in the sync channel added in 09.
- [x] Sources are the merge of `~/.spark/commands` and `~/.agents/commands` (recursive scan, skipping entries starting with `.`). The merge rule matches the CLI runtime: `.spark` wins on name conflicts. The target-side list merges by the same rule.
- [x] All commands are written to the remote `~/.spark/commands`.
- [x] The alignment key is the relative path with `.md` removed, formatted as `/git/commit`; file bytes are copied as-is, without going through the form save API.
- [x] Enabled-state overrides are keyed by absolute file path: new items are converted to target-side paths and carry the source state; updated items keep the target-side state. Writing `config.json` reuses the hardened write path from 01.
- [x] When a same-named remote command lives in `~/.agents/commands`, it is marked as not syncable under the general override rules, with the reason written. Other commands are unaffected; the category is not disabled as a whole.
- [x] Refresh the remote slash commands after pushing.
- [x] Chinese and English copy both complete.
- [x] Write tests first, then change code.

## Verification

- Seam 1: nested-directory commands, merging the two source directories with `.spark` winning, enabled-override key conversion (including Windows source to POSIX target), updates preserving target state, and only disabling the item when the remote same-named item lives in `.agents`.
- Seam 3: push a disabled command in a subdirectory and a command from `~/.agents/commands`, then assert the files and the disabled state in the remote `~/.spark/commands`.
