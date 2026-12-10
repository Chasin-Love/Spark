# 01: Harden config.json Writes

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** When the user changes command, hook or skill enabled state on the settings page, and when the migration wizard imports MCP and plugin directories, if the user-level `config.json` is already corrupt, the operation fails with a clear message instead of writing the file back as empty config, wiping MCP, plugin and other settings. With a healthy file, every write re-reads the latest content, changes only its own fields, then atomically replaces. Existing settings-page save behavior and results are unchanged. Later sync tickets' overwrite writes all depend on this write path.

**Blocked by:** None (can start immediately).

## Acceptance criteria

- [x] When the command, hook and skill writers write the user-level `config.json` and the file exists but has invalid JSON → return an error, file bytes unchanged; the settings page keeps its existing failure feedback.
- [x] Migration import (`packages/services/src/settings-sync/settingsSyncService.ts`, writing MCP and `plugins.dirs`) also reuses `updateJsonObjectFile`: a corrupt file returns an error with bytes unchanged; re-read before writing, change only its own fields, atomic replace.
- [x] A missing file is created normally; an empty-object file is written normally.
- [x] Re-read the latest on-disk content before writing; in the final file, fields owned by other writers (MCP, plugins, other categories) are preserved as-is.
- [x] Writes use temp-file-plus-rename atomic replacement; a mid-write failure leaves no half-written file.
- [x] No new cross-process lock, no retry or timeout fallback added.
- [x] A comment at the fix states the root cause (a read failure was treated as an empty object, so the whole file was overwritten) and the fix.
- [x] Tests before code changes.

## Verification

- Service-layer unit tests with a temp HOME: a corrupt file is rejected with bytes unchanged; the three writers each preserve other fields; after writing two categories in sequence, both fields are present.
- Service-layer unit tests: migration import rejects a write to a corrupt `config.json` with bytes unchanged; with a healthy file, other fields are preserved.
- Existing unit tests and E2E for the command, hook and skill settings pages and the migration wizard pass.

## Comments

- 2026-10-16 follow-up fix (decisions.md item 16): migration import `settingsSyncService` now writes `config.json` (MCP `mcp.servers`, plugins `plugins.dirs`) via `updateJsonObjectFile`, and both user-level and project-level `config.json` take this path; with a corrupt file, that item is marked failed in the migration result with bytes unchanged; when plugin registration fails, the plugin directory placed this round is deleted, so a repaired config置后重试被判成 targetExists。
