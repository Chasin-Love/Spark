# Scheduled task creation count limit

## Product semantics

- A single local task index keeps at most `20` scheduled task definitions.
- The counting scope matches the management page's `listAllAutomations()`, covering all projects; it is not 20 per workspace.
- All lifecycle states like `active`, `paused`, `completed`, `failed` occupy a slot.
- Off-peak tasks are a separate domain and do not count toward the 20 scheduled task limit.
- Updating, running, pausing and resuming existing tasks is unrestricted; only deleting a scheduled task definition frees a slot.
- All creation entries, manual form, templates, session `CronCreate`, obey the same limit.

## Boundaries and timing

The UI blocks creation early based on the loaded full list and shows a localized hint; that check is only interaction feedback, not the final consistency boundary.
Service-layer creation is finally serialized by a SQLite write transaction checking the total, preventing concurrent creation from multiple desktop windows or session tools from both passing on a stale count.

```text
UI / CronCreate
      |
      v
AutomationService.create
      |
      v
BEGIN IMMEDIATE
      |
      +-- COUNT(all lifecycle states) >= 20 --> rollback + limit error
      |
      +-- COUNT < 20 --> INSERT --> commit
```

At the limit, completed or failed tasks must not be auto-cleaned, and the count must not be filtered by workspace, status or enabled state.

## Session tool failure boundary

Once `CronCreate` hits the global limit it is a product limitation the Agent cannot recover from on its own, not an ordinary retryable tool error:

- This creation modifies no task.
- Later unexecuted tool calls of the current model turn must be canceled.
- The current user turn only allows one more tool-less model reply, telling the user directly in the current language that the limit is reached and pointing them to the
  "Automations" (自动化) page to delete tasks manually and retry.
- That reply phase must not expose `CronList`, `CronDelete`, `CronCreate`, Bash or other bypass entries again.
- The Agent must not select, delete or overwrite existing tasks on its own; even if the current workspace's `CronList` has fewer than 20 entries, it must not use that to
  infer other workspaces' global slots or perform cleanup.

```text
CronCreate limit error
       |
       +-- cancel remaining tool groups in this model step
       |
       +-- lock all tools for the rest of this user turn
       |
       +-- one text-only response: explain limit and manual next step
```
