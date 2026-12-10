# Legacy Session Restore Skill

## Background

Legacy Spark session records are backed up to `~/.zcode-bak/v2/sessions`; the current new Spark uses `~/.spark/cli/db/db.sqlite` as the real session/message/part store and `~/.spark/v2/tasks-index.sqlite` as the app-side task list index. When restoring historical tasks, the user first picks the legacy agent, then the workspace to restore, and finally the specific conversation.

## Goals

- Add the workspace skill `restore-legacy-sessions`, guiding the Agent through the selection and verification before legacy session restoration.
- Provide a read-only scan script listing candidates at the agent, workspace, and conversation layers.
- Each candidate shows the legacy snapshot status, the new CLI DB status, and the task-index status, avoiding duplicate imports.
- The skill only does dry-run/planning by default; before actually writing to the databases, the target scope and rollback backup must be confirmed first.

## Non-goals

- No legacy runtime is restarted.
- Legacy task stream/queue/owner state is not migrated into the relay or main process.
- The scan script never writes to `db.sqlite` or `tasks-index.sqlite`.

## Data mapping

- Legacy source: `~/.zcode-bak/v2/sessions/{workspaceHash}/{legacyTaskId}.json`
- The new session prefers the stable session id from the legacy snapshot, falling back to the legacy task id when missing.
- Legacy snapshot ID: `meta.taskId`
- workspace isolation key: `workspaceIdentity?.trim() || workspacePath`
- CLI DB hit: `session.id = restoredTaskId`
- task-index hit: `tasks.task_id = restoredTaskId and tasks.workspace_path = workspacePath`
- The restored runtime provider is uniformly written as `glm`. The `meta.provider` in the legacy snapshot only marks the historical source and is not written to the task-index `provider` or the CLI message `providerID`.
- Legacy session restoration writes neither the task-index `migration_source` nor `meta_json.migrationSource`. That field is currently only used by the `claudeCode` path of Claude Code native imports; adding an unmodeled `legacy-session` meaning is avoided.
- The task-index `meta_json.taskId` must equal `restoredTaskId` and must not keep the legacy snapshot's `meta.taskId`, otherwise the UI reading meta would get the legacy task id.
- The CLI DB must write both `message` and `part`. The detail page rebuilds the visible body and tool-call order from the `part` table; having only `message.data.content` makes the task openable but leaves the history area blank.

## Skill workflow

By default only the backup source `~/.zcode-bak/v2/sessions` is scanned; the destination is still the current `~/.spark/cli/db/db.sqlite` and `~/.spark/v2/tasks-index.sqlite`. To inspect the original directory, pass `--legacy-dir ~/.spark/v2/sessions` explicitly.

1. Scan agents:
   `node .agents/skills/restore-legacy-sessions/scripts/scan-legacy-sessions.mjs agents`
2. After the user picks an agent, scan workspaces:
   `node .agents/skills/restore-legacy-sessions/scripts/scan-legacy-sessions.mjs workspaces --agent glm`
3. After the user picks a workspace, scan conversations:
   `node .agents/skills/restore-legacy-sessions/scripts/scan-legacy-sessions.mjs conversations --agent glm --workspace /path/to/workspace`
4. Dry-run classification of the selected conversation:
   - `ready`: both the CLI DB and the task-index already have it.
   - `needs-cli-db`: the task-index has it, but the CLI DB lacks the session; the real session must be rebuilt from the legacy snapshot.
   - `needs-task-index`: the CLI DB has it, but the task-index lacks the index entry; the index must be added.
   - `needs-full-import`: both sides are missing; a full import is needed.
5. After confirming a single conversation to restore, run the restore script:
   `node .agents/skills/restore-legacy-sessions/scripts/restore-conversation.mjs --snapshot ~/.zcode-bak/v2/sessions/<workspaceHash>/<legacyTaskId>.json`

## Safety constraints

- Both databases, `tasks-index.sqlite` and `db.sqlite`, must be backed up before any write.
- Re-running must be idempotent: an existing real session never overwrites the user's later conversations.
- task-index updates must preserve the existing `pinned`, `archived`, `deleted`, and `title_overridden`.
- A task-index conflict update must clear any `migration_source` mistakenly written by an older restore flow and keep `provider = "glm"`.
- CLI DB restoration must write at least one `text` part for each legacy message; an assistant message must also keep any mappable tool parts and fill in the previous user message's `parentID`.
- UI / remote recovery implementations must not spread the `web-remote-replayable` recovery semantics into the desktop `desktop-continuous` main chain.

## Verification

- The scan script outputs the agent, workspace, and conversation layer lists under the default path.
- The JSON output parses with `jq`.
- The skill structure passes `quick_validate.py`.
- Run `pnpm typecheck` and `pnpm lint` after the changes.
