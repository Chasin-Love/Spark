# Workspace Hook Trust User Guide

Workspace/project Hooks come from repository config and can execute local commands, so they are untrusted by default. Opening a workspace,
enabling the general ordinary-Hooks switch or confirming a deep link does not authorize them automatically.

## Trusting in Settings

When a natural event hits an untrusted Hook, the conversation continues as usual and the Hook stays fail closed. A Hook icon appears to the right of the composer permission selector, with a dot in its top right indicating unread. Click the icon to view the pending-review note,
and the dot disappears; clicking "Go to Review" enters `Settings → Hooks → Workspace`, clicking "Ignore" hides this reminder.
After closing the popover you can click the icon to reopen it; a Hook config version change or a new session re-triggers the reminder.

An untrusted row shows "Trust" only to the left of the rightmost config switch:

```text
Hook name and command                                  [Trust] [Switch]
```

- Clicking "Trust" establishes a persistent Trust for the current `workspaceIdentity + hookDeclarationDigest`; the button disappears on success.
- The config switch only controls whether the Hook is enabled; it neither establishes nor revokes Trust.
- The page offers no this-time-only authorization, batch trust or inline revocation.
- Closing settings, timing out or disconnecting all count as "no decision" and do not change Trust.

Trust only affects events that happen naturally afterwards. A SessionStart already skipped for being untrusted is not backfilled on the current task's next
message; it runs at the earliest on the next real new task/session SessionStart.

When the declared command, matcher or other semantics change, the digest changes: the new declaration returns to untrusted and the button reappears;
unchanged declarations keep hitting the original Trust. `onError: "deny"` (blocking tool calls when the Hook fails) also counts as execution semantics:
adding or removing it changes the digest; omitting it or writing `allow` does not change the digest.

Workspace scripts the declaration calls directly also count, e.g. `./scripts/check.sh`, `bash .spark/hook.sh`,
or the process form `{ "command": "node", "args": [".spark/audit.mjs"] }`. After the script content changes, that entry returns to untrusted;
re-trusting restores it. If the script is modified mid-session, this Hook is blocked before every run in this session until the script returns to the trusted content;
only after re-trusting on the settings page do newly started tasks run with the new content. If it is a PreToolUse guard configured with `onError: "deny"`, tool calls in this session keep being rejected.
If the entry script no longer exists when a new task starts, this Hook cannot be trusted and is skipped, and the guard no longer blocks tool calls; restore the script and re-trust it. After upgrading, such Hooks need to be re-trusted once.

When the entry script does not exist or cannot be read, there is no reviewable content: this Hook cannot be trusted and will not run, and the settings page explains why.
After the script is created or readable again, the "Trust" button reappears based on its actual content. When a trusted script is deleted or becomes unreadable, this Hook likewise stops running.

Only the entry script participates in the check. Log, status and other files in the arguments do not participate, and a Hook rewriting them does not invalidate trust.
The following forms cannot identify an entry and keep the original declaration-level trust - script content changes do not trigger re-trust: pipes, `&&`, `cd` prefixes,
quoting, interpreter launch options, wrapper commands like `npx`/`npm run`, custom shells. When you need content binding, move that logic into a script,
then call it with the direct form above. On Windows, the `command` type does not do script content binding; use the process form when binding is needed. For the full rules see the [Hook Trust Spec](specs/workspace-hook-trust.md#129-直接入口脚本绑定d24).

`Allow once` in ordinary tool execution permission is a separate permission system, not part of Workspace Hook Trust.

## Worktree Tasks

Worktree tasks share trust records with the source repository: a Hook already trusted in the source repository with identical content in the worktree runs directly.
When the declaration or entry script in the worktree differs from the source repository (for example the source repository has uncommitted modifications), that entry is pending review in worktree tasks.
Clicking "Go to Review" in a worktree task makes the settings page list Hooks by that worktree's files, with a note above the list saying
"Trust will apply to both the source repository <path> and its worktree". After clicking "Trust", the task's pending-review reminder disappears.
After switching manually in the scope menu, the settings page returns to listing Hooks by the project main directory.

## Security and Recovery

- managed `deny` always outranks user Trust.
- When the rollout gate is off, all project Hooks hard block; existing records are kept but not read.
- Stale task/run/remoteSession/generation/snapshot responses are rejected before writing the Trust store.
- Desktop continuous and mobile replayable use the same Runtime-authoritative review binding; reconnecting cannot widen authorization.

To revoke existing records, use the trusted admin/CLI entry to revoke by exact digest; the config switch carries no revocation semantics.

### Corrupt Trust Store (`workspace_hooks_trust_store_corrupt`)

The persistent Trust store (`~/.spark/security/workspace-hook-trust-v1.json`, redirectable by the user config's
`storage.dir`) is parsed against a full strict schema: JSON syntax errors, a missing `schemaVersion`,
a record missing required fields (`decision` / `grantedAt` / `digestAlgorithm` etc.), illegal timestamps, unknown
fields and the like are all judged corrupt and fail closed - every consumer (Settings UI, Runtime admission, CLI)
reaches the same conclusion for the same file, no `trusted_persistent` is shown under corrupt, and all Hooks are
skipped by the soft gate as untrusted.

`zcode hooks trust status` explicitly returns
`reasonCode: workspace_hooks_trust_store_corrupt` (not `pending_trust`) for a corrupt store, and `grant` /
`revoke` are rejected until it is repaired. On first read the corrupt file is renamed to
`workspace-hook-trust-v1.json.corrupt-<timestamp>`; recovery: restore the file from backup, or after confirming
nothing needs keeping, delete the `*.corrupt-*` leftover to rebuild an empty store, then run grant again.

## Manual Acceptance

The repository provides a harmless fixture:

```bash
node scripts/create-workspace-hook-trust-uat-fixture.mjs
```

For the complete operations and expected results see
[`workspace-hook-trust-manual-acceptance.md`](./testing/workspace-hook-trust-manual-acceptance.md)。
