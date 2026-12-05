# Onboarding Migration Flow

## Entry Points

The migration wizard has no welcome view. Every entry opens the first step `Sessions` directly:

- Settings → Data & Stats → Data Sync → `Migrate` (desktop only).
- First run: when the settings-sync detection finds importable content, the wizard opens automatically.
- The occupation onboarding, when the user opts in to migration.

The first step's bottom-left button is `Cancel`; it closes the dialog and marks the first-run prompt as handled. The other steps keep `Back` / `Continue` / `Begin migration` / `Finish`.

The settings sidebar has no separate Onboarding entry. `General` → `Open onboarding` opens the occupation onboarding, not this wizard.

All entries go through the store request `requestOnboardingDialog()`; the dialog is mounted once in `Root.tsx`.

## Current Flow

Onboarding now uses a multi-step wizard:

1. `Sessions`
   - Only selects workspace scope for session migration.
   - Does not start importing.
2. `Agent Settings`
   - Only selects provider / skill / plugin categories.
   - Does not start importing.
3. `Migration`
   - Runs the unified import pipeline.
   - Shows shared progress while running.
   - Reuses the same step to show the final result summary after migration completes.

The current visible step order is:

1. `Sessions`
2. `Skills`
3. `MCP Servers`
4. `Commands`
5. `AGENTS.md`
6. `Migration`

## Session Scan Source

- Desktop onboarding / settings migration scan reads native Claude Code history from `{HOME}/.claude/projects/**/*.jsonl` (also tries `os.homedir()` and `SPARK_DATA_BASE_DIR` as HOME candidates).
- Implementation: `packages/services/src/session/claude-native/claudeNativeSessionImportRepo.ts`, wired through `IZCodeTaskService.scanImportableClaudeSessions`.
- Imported tasks are indexed with `provider: "claude"` and `migrationSource: "claudeCode"`. Spark Agent task lists filter to `glm` by default but also include rows with `migration_source = claudeCode`, so migrated history appears in the sidebar without mixing in stale non-migrated Claude index rows.

## Claude → Spark Session Import

Claude Code native `.jsonl` and the Spark protocol snapshot are **not the same format**; importing normalizes at the services layer:

1. `claudeNativeSessionImportParser.ts` reads the jsonl, filters sidechain / synthetic assistant messages, and aggregates multi-part assistant messages into `ZCodePersistedMessage[]` of "one user turn + one assistant turn".
2. `session/create` supports `importedHistory`; the import service creates a real Spark Protocol session and writes the normalized history messages into the zcode-cli session store. The imported `taskId` is the real `sessionId`, so later `sendPrompt`, `setModel` and `setMode` all keep hitting the same runtime.
3. `buildImportedClaudeTaskFile.ts` still generates the migration backup snapshot; before generating, it cleans source-side runtime fields by property path, filtering `meta.mode`, `meta.model`, `meta.provider` and `messages[].model` by default, so Claude Code's model/mode/provider cannot pollute the current Spark workspace's runtime selection.
4. `persistImportedClaudeTask.ts` writes `~/.spark/v2/sessions/{workspaceHash}/{taskId}.json` (legacy snapshot backup) and syncs the sqlite task index plus the `workspace_task_list_changed` broadcast. The new import path's list metadata comes from the real Spark session while keeping `migrationSource: "claudeCode"`.
5. The native jsonl copy is copied to `~/.spark/v2/agent-config/claude/{workspaceHash}/projects/...` for the later Claude continue-chat path.

When opening a migrated task, restore from the real Spark session first; only when old data has no corresponding protocol session does it fall back to **legacy session JSON** read-only history recovery.

## Claude User Memory → Spark Default AGENTS

- The `AGENTS.md` step checks the Claude user memory file at `{HOME}/.claude/CLAUDE.md`.
- If the source file exists, the step can copy that file to `{HOME}/.spark/AGENTS.md`.
- `~/.spark/AGENTS.md` is the user-level default instruction file. The runtime reads it when present and merges it before the workspace `AGENTS.md` resolved from the current working directory up to the project root.
- This migration is explicit and selected by the user in the wizard. It is not part of the generic skills / commands / MCP import selector because it intentionally overwrites one well-known default instruction file instead of importing only missing resources.
- Before the wizard enters the final `Migration` step, selecting this copy action must open a confirmation dialog. The copy action may replace an existing `{HOME}/.spark/AGENTS.md`, so the dialog must clearly say that the default AGENTS configuration will be overwritten.
- The service layer performs the copy against the user's home directory. `workspacePath` / `workspaceIdentity` are only carried for logging / request correlation and must not be used as the target filesystem path.
- Remote and mobile remote-control paths must not introduce a separate runtime for this copy action. The action stays behind the existing host-process settings-sync service boundary.

## Implementation Notes

- `packages/ui/src/onboarding/OnboardingDialog.tsx`
  - Owns the wizard state and unified execution flow.
- `packages/ui/src/onboarding/useOnboardingAgentsFileMigration.ts`
  - Loads the Claude user memory migration status and executes the confirmed copy action.
- `packages/ui/src/onboarding/OnboardingDialogParts.tsx`
  - Owns shared wizard chrome such as sidebar, header, and footer.
- `packages/ui/src/onboarding/OnboardingFlowParts.tsx`
  - Owns per-step content rendering.
- `packages/services/src/settings-sync/settingsSyncService.ts`
  - Owns the filesystem operation that copies `{HOME}/.claude/CLAUDE.md` to `{HOME}/.spark/AGENTS.md`.
- `apps/spark-cli/packages/adapters/src/context/index.ts`
  - Resolves `{HOME}/.spark/AGENTS.md` and workspace `AGENTS.md`, then merges both when both exist.

## UX Rules

- First-launch check and manual open share the same wizard, but an async result belongs only to the request that started it. Manual open, close, workspace switch (including identity) or unmount all invalidate old requests; neither stale success nor stale failure may open/close windows, reset selections or overwrite migration results.
- Manual open takes over a still-running first-launch check and finishes detection and loading itself. It must not keep only `open` while leaving a permanent loading, and detection must not be started inside a React state updater.
- Without a manual takeover, an already-handled first-launch prompt and an empty detection result stay closed; the first-launch prompt's persisted meaning is unchanged. Once importing starts, a late detection must not overwrite import progress or results.

- Selection steps never trigger import immediately.
- Import only starts after entering `Migration`.
- The `AGENTS.md` step is also a selection step. It must not copy files until the user starts migration and confirms the overwrite dialog.
- The `Migration` step owns both the running state and the completed result state.
- The settings page reopens the wizard from Data Sync → `Migrate`, always at the `Sessions` step.
