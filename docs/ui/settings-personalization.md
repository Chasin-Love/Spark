# Settings page "Personalization" (user custom instructions)

## Background

The user custom instructions (Personalization) capability: the user writes a global instruction that the Agent follows in every conversation. It lives as the first item, "个性化" (Personalization), in the settings page's "Agent 能力" (Agent capabilities) group.

The interaction has only one level: clicking "个性化" (Personalization) in the sidebar opens the editor directly, with no list entry → secondary edit page jump.

## Single source of truth: `~/.spark/AGENTS.md`

The file the editor reads and writes is the CLI's existing user-level default instructions file `{home}/.spark/AGENTS.md`; no new storage is added:

- On the CLI side, `resolveUserInstructions` in `apps/spark-cli/packages/adapters/src/context/index.ts` treats it as a `scope: "user"` instruction source, injected with the workspace `AGENTS.md` into every session's Request User Context (read cap 100KB, truncated beyond that).
- So "save and it applies to all later sessions" needs no protocol or CLI change; a missing or empty file is equivalent to unconfigured.
- Home resolution must exactly match the CLI adapter: `env.HOME || env.USERPROFILE || os.homedir()`. It does not use `SPARK_DATA_BASE_DIR` (the CLI ignores it when reading this file), nor `SPARK_DESKTOP_HOME_DIR` (the agent subprocess does not honor it). e2e points `HOME`/`USERPROFILE` at an isolated directory, so the chain is naturally consistent.
- The onboarding CLAUDE.md migration (settings-sync, see `packages/services/src/settings-sync/settingsSyncService.ts`) writes the same file, and the two coexist: both are just ordinary reads and writes of that file.

## Service boundary

- The capability hangs on `ISettingService`: `getUserInstructions()` returns `{ content, filePath }` (`content` is an empty string when the file is missing); `saveUserInstructions(content)` writes back atomically and creates the `~/.spark` directory on demand.
- **Write ordering is guaranteed by the service (CR-01)**: `saveUserInstructions` queues in-process FIFO and holds an atomic lock on the file. `atomicWriteText` only guarantees each single replacement is complete; under slow IO a late rename from an old write would overwrite new content with old, so after queuing, the tail of the queue holds the latest draft. `getUserInstructions` drains the write queue before reading, so reopening right after a save never reads stale content. Concurrent writes to this file across multiple Host instances have no version arbitration yet (the desktop is currently single-Host, so this is not a real path).
- **Directory creation happens before lock acquisition (CR-01 regression fix)**: `acquireFileLock` creates the lock file with a non-recursive `mkdir`, so acquiring the lock fails outright with ENOENT when `~/.spark` does not exist; therefore "create the directory on demand" must happen before lock acquisition. The desktop Host writes `~/.spark/v2` at startup, so a missing directory is rare in practice, but this ordering guarantees the first save still succeeds in any environment (such as a home where the CLI has never run). A UI-level E2E cannot construct "app started but `~/.spark` missing" (startup itself creates the directory); that branch is guaranteed by the ordering structure.
- **File permissions are pinned private (CR-01 permissions)**: writes use `atomicWritePrivateTextFile` (temp file `0600`, then rename). The mode-less `atomicWriteText` must not be used: after rename swaps the inode, an existing `0600` file would loosen to the umask default (commonly `0644`), letting other accounts on the same machine read the user instructions. Pinning `0600` only tightens, never loosens, existing permissions.
- **Byte cap consistent with Agent reads (SG-01)**: the shared constant `USER_INSTRUCTIONS_MAX_BYTES` (`packages/shared/src/userInstructions.ts`, 100KB, aligned with the CLI adapter's DEFAULT_MAX_BYTES, and changes must stay in sync on both sides). The service `saveUserInstructions` throws `user_instructions_too_large` over the cap (the last line of defense, against other RPC callers bypassing the UI); the UI shows a UTF-8 byte count (`x KB / 100 KB`), blocks saving over the cap and says so, preventing the misread of "saved successfully but the Agent silently truncated".
- The UI renders the editor **only on the desktop local entry** (`isDesktop`): a phone remote control's base services may belong to a remote Source, since `remoteWorkspaceServiceCollection` registers the remote Source's `settingService` into that workspace's service collection, and a file path is not a cross-machine identity, so editing would write to the wrong machine. Web only shows the "go to the local desktop settings" guidance (same as the Memory section's localOnly precedent) and never reads or writes. When the desktop activates a remote workspace, editing still targets the local file (a remote agent's instructions file belongs to the remote machine and is not covered by this feature). The UI copy states clearly: "applies to later sessions of the Agent on this machine; remote devices need separate configuration".
- Web/phone remote control always only shows the go-to-local-desktop guidance and never calls the personalization read/write service; the local stub before a bridge connects throws an unsupported error as defense only.

## UI behavior

- First item of the sidebar "Agent 能力" (Agent capabilities) group, before "记忆" (Memory); icon `User`.
- Outer layout: title (rendered by the settings page frame) → description (`text-ui-base text-foreground-subtle`, no "learn more" entry) → the editor laid directly on the page background (**no card wrapper**), with the save/cancel action area below it. The editor uses `SettingsFormTextarea` (a `border-input-border` gray outline, clearly visible in the light theme; the base `Textarea`'s `border-input` is white in the light theme, invisible).
- **Explicit "save/cancel" (the requester's final decision)**: below the editor, inside `SettingsFormActions`, save (`size="lg"` primary button, enabled only when dirty and under the cap) + cancel (ghost, discards changes and restores the saved content); `Ctrl/Cmd+S` is equivalent to the save button (the browser save dialog is prevented); the dirty state shows an "unsaved changes" hint. An earlier "auto-save + unload flush + localStorage failure stash" implementation went through three review rounds whose timing defects (concurrent commit ordering, unload baseline race, cross-Host stash cross-writes) all came from that shape; explicit save deletes the whole class of problems and needs no background stash.
- **Form state ownership lives in a module-level store outside the component (round-4 CR-01)**: draft, baseline and in-flight save state are gathered into the module-level zustand store of `PersonalizationSection.tsx`. When the section is switched away mid-save, the component unmounts and the draft in its state has no surviving owner, so after a write failure it can neither be retried nor copied. The store does not deactivate on unmount: re-entering the section restores the draft if the file content still equals the baseline (not externally changed), including the save-failed state, which can be retried; if the file was externally changed, the file wins.
- **Two invalidation layers (round-5 CR-02)**: `generation` binds to the `settingService` instance identity (the connection boundary); an instance change resets everything and invalidates in-flight callbacks from the old connection. `loadRequestId` marks each read request (the request boundary); a late old read, one that returns after a newer read started or a save happened, must not be applied to the store, preventing an old snapshot from overwriting the saved new baseline and draft. The two versions are different timing boundaries and cannot be shared.
- **Read state (CR-02)**: the editor is disabled until the read succeeds; a read failure shows failure copy with a "重试" (retry) button (`common.retry`), and a failed read must not be treated as an empty file for the draft baseline, or the user's input could not be saved safely. On first entry a missing file is not an error: the textarea is empty and directly editable.
- The editor uses no monospace font for natural-language instructions (monospace is only for technical content like JSON).

## Verification

- E2E（`packages/desktop/test/e2e/settings/agent/settings-personalization.test.ts`）：
  - "个性化" (Personalization) is the first item of the "Agent 能力" (Agent capabilities) group;
  - clicking it shows the editor directly (no secondary page, no card);
  - on first entry, an empty editor shows even when `{HOME}/.spark/AGENTS.md` does not exist; typing creates no file, and the file is created and written only after clicking save;
  - leaving and re-entering the section echoes the content (the file is the single source of truth); cancel discards changes and the file is unchanged;
  - clearing and saving empties the file content;
  - over 100KB (including multi-byte characters), saving is blocked with a notice, and saving resumes once back under the cap;
  - an unsaved draft survives switching across sections (PZ-05);
  - with a save in flight, switching away and hitting a host lock-held write timeout failure, re-entering the section restores the draft and a retry save succeeds (PZ-06, using a test process holding `AGENTS.md.lock` to construct a deterministic failure timing).
- Code checks: typecheck, lint, architecture:check --changed.
