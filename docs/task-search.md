# Task Search

Below "新建任务" ("New task") the sidebar offers a "搜索" ("Search") entry, shortcut `Cmd/Ctrl+K`. The entry opens the unified Command Center; with an empty query it shows the current task's recent changes, recent tasks and grouped commands, and after typing keywords it matches commands, task bodies and files across the active tasks and files of the currently open workspace.

Search data still comes from each workspace scope's `forgeTaskService.listTaskList`: a local workspace queries through this window's
shared Local Host, isolated by workspaceKey; a remote workspace queries the Remote Host that owns its remote session.
A workspace scope does not mean a separate Host process. The UI never reads session JSON directly, avoiding bypassing the desktop / web remote service boundary.

To support body search, the task sqlite index adds a `searchable_text` field. Message bodies are synced when a task is saved; old sessions are backfilled from session snapshots in schema migration 3. The body index keeps at most 200000 characters, so long sessions do not grow `tasks-index.sqlite` without bound.
