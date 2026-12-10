# SSH remote Skills sync design

> **Superseded (2026-10, ticket 14)**: skill sync has been merged into the [data sync spec](../../remote/data-sync.md). The "UI design", "Service boundary" and "Data flow" of this document, and the conflict policy of skipping same-named skills, are superseded: the old skill sync dialog, old methods such as `listRemoteUserSkillStatuses`, and the separate entry logic of the Header / sidebar / settings page / connection wizard have been deleted, and the 6 entries now all open the data sync dialog (shown on the SSH, WSL and Docker remote tabs). The skill source and dedup rules, and the motivation for symlink and size limits, can still serve as background; the data sync spec prevails.

## Background

Spark skills are currently read from the runtime file system. A local workspace reads the local user-level and project-level skills, and SSH / Docker / WSL remote workspaces read the skills in the remote file system. A remote workspace can use skills, but only if the matching `SKILL.md` directory already exists on the remote machine.

The existing `SettingsSyncService` solves the problem of "importing from an external Agent into Spark" within the same runtime, and cannot write a local directory to the remote over SSH. The existing remote connection layer has an internal `IRemoteBackend.upload()`, but `RemoteConnection` exposes only `services` to the upper layer, and the generic upload capability should not be exposed directly to the renderer for the sake of skills sync.

## Goals

- Allow the user, in a connected SSH remote workspace, to sync local user-level skills to the remote user-level `~/.spark/skills` of that SSH host.
- The local syncable candidates must match the local user-level skill discovery semantics: they include `~/.spark/skills` and also the compatible directory `~/.agents/skills`; when a same-named skill in `.agents` is already covered by `.spark` by directory name, skill name or the real path of `SKILL.md`, only the `.spark` version is shown. Candidate discovery must support grouping directories recursively and follow directory symlinks; when syncing to the remote, plain directory contents are written, and no symlinks are created on the remote.
- Support item-by-item selection and select all.
- When a same-named skill already exists on the remote, skip it by default and do not overwrite.
- After sync completes, show the synced / skipped / failed result, and refresh the remote skills list.
- The UI entry must express clearly that the action target is "此 SSH 主机" (this SSH host), so users do not mistake it for a global setting.
- Keep the `workspaceIdentity` / `remoteSessionId` routing boundary of the remote workspace, and do not let a remote request land on a local service by mistake.

## Non-goals

- The first version does not support overwriting a same-named remote skill.
- The first version does not put the skill sync entry in the task context menu; skills sync is a host / workspace level action, not a task level action.
- The first version does not support one-click sync of unconnected SSH history items; syncing a history item needs a temporary SSH session, to be designed separately later.
- The first version does not sync plugin-managed / system skills, and does not sync the local plugin install state to the remote.
- The first version does not write to the remote project directory `.spark/skills` by default.
- No new generic remote file write API is added.

## UI design

Add a reusable dialog `RemoteSkillSyncDialog`, and all entries open the same dialog.

Entries fall into three classes by priority:

1. The main entry in the remote workspace header / overflow menu: `同步 Skill` (Sync Skill). The `...` menu of the left workspace row also provides an entry with the same name, so the user can operate on the current SSH workspace directly from the project list. The two entries show only when the current workspace is a connected SSH remote.
2. The management entry of `Settings > Skills`: `同步 Skill` (Sync Skill). It shows only when the recent or current workspace is a connected SSH remote. The top of this section must show the current context, for example `SSH user@host · /home/dev/project`, making clear that the current list and the sync target belong to the remote context.
3. The auxiliary entry in the SSH connection dialog: shows `同步 Skill` (Sync Skill) only after SSH is connected and it has entered the remote directory selection / connected stage. It is not placed next to the login parameter form.

`SettingsPage` is currently a mixed form of "global settings shell + some workspace-scoped sections": `PluginsSection`, `CommandsSection` and `SubagentsSection` already receive `activeWorkspacePath` / `activeWorkspaceIdentity`, and `SkillsSection` also needs to change to explicitly receive `workspacePath`, `workspaceIdentity`, `remoteSessionId` and `remoteTarget`, avoiding implicit reads of the tab store inside the settings page that would blur the context.

Dialog content:

- The top shows the target SSH host and the remote user-level target directory.
- A compact exclamation risk icon is shown on the right of the title, using the existing tooltip component to carry the explanation text. The hint must explain: sync migrates local Skills to the remote host, but cannot guarantee that all dependent data and the system environment are available; if a Skill is unavailable because of the remote system environment, permissions or missing dependencies, the user must install or fill in the dependencies manually on the remote server. This hint is a global sync risk note, takes no list space, and does not affect the target row and the filter wrapping on narrow screens. The tooltip is not shown automatically, only when the mouse hovers over the icon.
- The list shows local user-level skills, and each row contains the name, description, source path and sync status. The description is collapsed to one line by default, and the expand / collapse control sits on the same line as the skill name as an icon button; clicking the card body toggles the check, and clicking the checkbox, the name label or the expand button does not trigger a duplicate row-level toggle. The user-level candidate source stays consistent with the "个人" (Personal) skills in the local settings page, and must not scan only `~/.spark/skills` while missing `~/.agents/skills`, grouping directories or directory symlinks.
- On the right of the target row there is a `显示远端已存在` (Show existing on remote) checkbox as a filter, shown on the same line as the target host info and wrapping automatically on narrow screens; it is checked by default to keep the existing visibility. After unchecking, only rows with `remoteStatus.exists === true` are hidden, with no service re-request and no change to the remote state judgment. If no item is visible after filtering, an empty state "当前仅有远端已存在的 Skills" (Currently there are only Skills that already exist on the remote) is shown, with a hint that the user can check it again to view them. The dialog keeps the same height before and after filtering, and the change only happens in the internal list scroll area, to avoid dialog size jumps caused by a changing number of visible rows.
- Provide a single `全选` (Select all) checkbox; unselected / indeterminate / selected correspond to nothing selected, some missing items selected, and all remote-missing items selected. Unchecking this checkbox clears the current selection.
- Remote-missing skills are checked by default, and same-named skills that already exist on the remote are unchecked by default and marked "已存在，将跳过" (Already exists, will be skipped). When the filter hides existing items, the bottom count and select all still count only the syncable remote-missing items, and hidden items cannot be synced.
- The submit button shows the number selected.
- The completion page shows the synced / skipped / failed details.

## Service boundary

Add a restricted skills sync service, instead of exposing generic file writes:

- Local-side capability: enumerate syncable local user-level skills, and generate a restricted archive for the selected skills. The enumeration logic must cover `~/.spark/skills` and `~/.agents/skills`, and reuse the local user-level dedup semantics, including grouping directories and directory symlinks.
- Remote-side capability: receive the archive, import it into the remote `~/.spark/skills`, and skip when a same-named directory exists.

It is suggested to add `ISkillSyncService`, registered with the local host and the remote forge-server services. The renderer accesses it through the existing service routing:

- Local candidate read: use `useBaseWorkspaceServices()` to get the local base services.
- Remote status and import: use the remote services of the current SSH workspace, relying on `remoteSessionId` / `workspaceIdentity` resolution, and do not fall back to the local service.
- When the desktop renderer merges the remote workspace services, `skillSyncService` must be overridden with the remote service just like `skillsService`; otherwise the settings page / header entry would write the import result back to the local `~/.spark/skills` while the UI still shows remote sync success.
- When the desktop host's `init-remote` exposes the remote connection services directly, it must also register the remote `skillSyncService`; otherwise a renderer request on the `skill-sync` channel would wait for registration on the host side and fail with `Channel name 'skill-sync' timed out after 1000ms`.
- The remote `forge-server.cjs` version number may match the local one while the bundle content is still an old development package; the SSH connection deploy check must probe whether the deployed server bundle contains the `skill-sync` channel, and refresh the main server when it is missing.

Suggested service methods:

- `listSyncCandidates({ workspacePath?, workspaceIdentity? })`
  - When called locally, lists local user-level skills.
  - When called remotely, can be used to query whether a same name exists in the remote `~/.spark/skills`.
- `exportSkills({ skillIds })`
  - Returns a tar.gz binary archive with a manifest.
  - Only allows exporting discovered user-level skill directories.
- `importSkillsArchive({ archive, overwrite: false })`
  - Unpacks into the remote user-level `~/.spark/skills`.
  - `overwrite` is fixed to `false` in the first version.
  - Returns the synced / skipped / failed result of each skill.

Archive import must do path safety validation:

- Reject absolute paths, `..` path traversal, backslash paths, symlinks and special device files.
- Only allow writing to skill subdirectories under the target root.
- Each skill must contain `SKILL.md`.
- A local directory symlink is dereferenced into plain directory contents only at the export entry; the archive itself still must not contain symlinks or special files.

## Data flow

1. The user opens the sync dialog from the SSH workspace header, Settings Skills or the SSH connection dialog.
2. The dialog gets the local candidate skills through base services.
3. The dialog gets the existing remote skill names through remote services.
4. The UI checks remote-missing items by default, and the user can adjust manually or select all missing items.
5. On submit the local service generates the archive and the remote service imports it.
6. The remote service judges conflicts by skill name / directory name, and skips when a same name exists.
7. The UI shows the result, refreshes the remote `ISkillsService.list()`, and triggers the skill context invalidation of the remote draft session.

## Remote and local compatibility

- A local workspace does not show the remote sync entry.
- An SSH remote workspace shows the entry.
- A Docker / WSL remote workspace does not show the entry in the first version, to avoid extending the "SSH host sync" semantics to different transport targets.
- Web phone remote control adds no separate remote runtime. If the phone enters the same remote workspace host, remote services should still follow the shared-host attachment; in the first version the sync entry may be shown only on the desktop.
- All workspace-level state lookups use `workspaceIdentity?.trim() || workspacePath`, and path reads and writes still use the actual `workspacePath`.

## Error handling

- Remote disconnect: the dialog shows that the connection is disconnected, and forbids submit.
- No local user-level skills: show an empty state and no submit button.
- Partial failure: keep the successful results, show the error reason for the failed items, and allow the user to reopen the dialog and retry.
- Archive too large: the server returns a clear error. The first version should set a per-sync size limit, to avoid transferring an oversized directory over RPC.
- Insufficient permission: the remote service returns an error that it cannot create or write `~/.spark/skills`, and hints that the user should check remote user permissions.

## Tests and verification

- Unit tests:
  - The local candidate list contains the user-level skills of `~/.spark/skills` and `~/.agents/skills`, and excludes plugin / system skills.
  - Candidates in `.agents/skills` already covered by `.spark/skills` by directory name, skill name or the real path of `SKILL.md` do not appear twice.
  - A user-level skill under a grouping directory can be synced to the same relative directory on the remote.
  - A user-level skill in the form of a local directory symlink can be synced as a plain remote directory.
  - The exported archive contains only the selected user skills.
  - On import a same-named skill is skipped and the original directory is not overwritten.
  - Import rejects archives with path traversal, absolute paths, symlinks and a missing `SKILL.md`.
- UI tests:
  - A local workspace does not show the sync entry.
  - The SSH remote workspace header shows the sync entry.
  - `Settings > Skills` shows the context and the sync button in the SSH remote context.
  - The dialog supports item-by-item selection, select all missing items, and completion result display.
- Integration verification:
  - After syncing a local skill in an SSH remote workspace, the remote `ISkillsService.list()` can see that skill.
  - A remote skill with an existing same name is skipped.
  - After sync, creating or restoring a draft session shows the refreshed skills context.
- Repo must-run:
  - `pnpm typecheck`
  - `pnpm lint`

## Risks

- RPC binary transfer suits small to medium skill directories. If a user skill contains large assets, the first version size limit blocks the sync, and it can later change to a host temp file + backend upload.
- The Settings page mixes global and workspace scoped sections, so the current remote context must be made clear in the UI, otherwise users easily misread the sync target.
- The skill name and directory name conflict policy must stay stable. The first version uses whether the remote target directory exists as the basis for skipping, and shows the actual directory name in the result.
