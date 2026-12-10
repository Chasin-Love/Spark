# Bash Effective Shell Snapshot

## Background

The Bash tool's shell selection affects three kinds of behavior at once:

- Which shell actually executes Bash commands.
- Which Shell is shown in the provider-visible `# Environment`.
- The execution environment and prompt environment Explore subtasks inherit.

In the past these were read separately from environment variables, the execution adapter and settings/runtime config, so "the shell the model sees" and "the shell Bash actually executes" could disagree. This document defines the unified runtime contract.

## Core contract

The runtime maintains a runtime-level `ExecutionShellSelection` (`config.bashShellSelection`), which is the Bash tool's effective shell. The selection is not persisted: new sessions and cold resumes both read the user's current shell setting, and like other environment fields, changes are announced to the model through the environment bulletin.

- Neither normal session creation nor deferred draft prewarming resolves the user-configured shell selection.
- `apps/spark-cli/packages/core/src/runtime/methods/session-shell-environment.ts` is the sole owner of the session shell environment, responsible for initialization, reads and the EnvInfo patch before first send.
- Before a new session accepts its first input, the unified user-execution boundary reads the current shell candidates once from its Host via the `user-execution` scope of `session/requestRuntimePreferences`, then `initializeSessionShellEnvironmentIfNeeded()` initializes. This request waits at most 15 seconds; on timeout it blocks the first user execution with a protocol error, without retrying or silently falling back to another shell.
- Cold resume is the same as a new session: the resume entry initializes the selection with the same read before restoring history, and does not use the shell from session creation.
- Bash tool execution, the `# Environment` bulletin's `Shell` field (`display.name`), Explore subtasks' prompt environment and the child runtime all use the same selection.
- No hot update during a runtime's lifetime: if the user switches the shell setting within the same runtime, the current session keeps its initialized selection; new sessions use the new value immediately, and existing sessions use it at the next cold resume.
- A deferred draft session is only the hidden prewarmed state of a new conversation, not a stable session the user has started. Prewarm creation does not read the user-configured shell selection.
- Legacy `session/send`, V4 `sendText`, and create/resume/subscribe do not carry shell candidates; the Host read happens only at the Agent's unified user-execution boundary and the resume entry, so desktop/mobile and the various command entries must not each maintain their own branch.
- The app layer's normal prompts, goal external activity, expert workflows and script workflows share the same user-execution boundary. Any entry that starts a model turn or a workflow child agent must first call this boundary to initialize the shell, then start the turn or create the child runtime.
- The protocol's `session/create` / `session/resume` do not accept shell candidates, so callers cannot mistakenly override the session shell at create or resume time.
- The `runtime/bash_shell_selection` session entry written by old versions is no longer read and is not migrated.

## Bash Runtime `.sh` Snapshots

The Bash tool runtime has three similarly named snapshots with different responsibilities:

1. session shell selection
   - Managed by `apps/spark-cli/packages/core/src/runtime/methods/session-shell-environment.ts`.
   - Decides the current runtime's effective shell, the provider-visible `# Environment` Shell field, and the shell display Explore inherits.
   - Not hot-updated during the runtime's lifetime when settings switch; it is not a `.sh` file and is not persisted.

2. shell init snapshot
   - Managed by `apps/spark-cli/packages/adapters/src/exec/shell-init-snapshot.ts`.
   - Under POSIX/Git Bash, the adapter's first login-shell run of the snapshot creation script sources the user's rc files and writes functions, aliases, shell options and PATH into `shell-snapshots/snapshot-${shell}-${timestamp}-${random}.sh` under Spark storage.
   - Export policy for functions/options/aliases: exported only when a user rc exists, single-underscore completion functions filtered out, options/aliases output capped at 1000 lines, and `winpty` aliases filtered under Git Bash/MSYS/Cygwin.
   - The snapshot creation script writes the file using the adapter-side host path; Git Bash path conversion only happens when later real commands source the snapshot.
   - After creation succeeds, later Bash tool commands first source this snapshot, then run the real command with a non-login shell, i.e. spawn args change from `-c -l <command>` to `-c <command>`.
   - When creation fails, it degrades to the original behavior, continuing with `-c -l <command>`.
   - A hot resume that still reuses the same adapter/manager can keep reusing the ready snapshot in the current process.
   - Cold resume does not restore the snapshot file path; after initializing the current shell selection, the first Bash tool call recreates the shell init snapshot.
   - Cold resume or a new adapter does not scan/revive old snapshots, nor reuse same-named files by session/hash; a new process creates a new random snapshot file, and old leftovers are handled only by retention cleanup.
   - Before every real Bash command, the cached snapshot file is rechecked for accessibility; if the file is gone, this run falls back to a login shell, not skipping `-l`.
   - If the user cancels the command or closes the adapter during snapshot creation, the real model command is not spawned.
   - Snapshots created successfully by the current process are unlinked at `NodeExecutionAdapter.close()`; abnormal leftovers are cleaned by retention cleanup.
   - Retention cleanup deletes top-level `.sh` files under `shell-snapshots/` whose mtime is over 30 days old.
   - CMD and legacy shell neither create nor source a shell init snapshot.

3. Spark startup script snapshot
   - Generated and materialized by `apps/spark-cli/packages/adapters/src/exec/bash-startup-script.ts` from the execution request's `bashPrelude`; the core-side `bash-startup.ts` descriptor no longer exists.
   - This script is Spark-internal execution infrastructure, not provider-visible prompt content, and does not change the tool schema.
   - The `rg` fallback is always kept; whether `find` / `grep` map to `bfs` / `ugrep` is decided by the enhanced-search startup preference fixed when the root Session runtime materializes, enabled by default.

The execution order is: source the shell init snapshot first, then the Spark startup script, and finally the model command and the cwd capture trailer. The snapshot file path is not persisted as session state; after a cold resume the adapter lazily creates a new random snapshot based on the current shell selection. Old files cannot be restored directly as ready snapshots.

## Selection structure

`ExecutionShellSelection` is the single shell-selection data structure across contracts, adapters, core and bootstrap.

- `dialect`: execution wrapping semantics, currently `posix`, `git-bash`, `cmd` or `legacy-shell`. `legacy-shell` is produced only when POSIX finds no bash/zsh (`/bin/sh`).
- `source`: the selection's origin, currently `auto-detected`, `user-config` or `legacy-fallback`.
- `path`: the resolved executable path. A legacy fallback may have no path.
- `display.name`: the provider-visible stable name, such as `zsh`, `bash`, `Git Bash`, `cmd.exe`, `system shell`. Absolute paths are forbidden here. `dialect=cmd` always writes `cmd.exe` (`WINDOWS_CMD_SHELL_DISPLAY_NAME`); an explicitly chosen CMD and the Windows fallback use the same spelling.
- `id` / `label`: metadata for settings items or diagnostics, not a provider-visible contract.

Runtime config uses only `bashShellSelection` as the source of truth. The underlying execution adapter's command still carries this selection via the existing `shellOverride` field, but the runtime / tool context no longer maintains a second `bashShellOverride` state.

## Resolution rules

macOS / Linux:

- Prefer resolving an available `zsh` / `bash`.
- If `$SHELL` itself is an executable `zsh` or `bash`, it can be used directly.
- If the user uses a non-Bash-compatible shell like `fish`, `fish` is not used as the Bash tool shell; keep looking for `zsh` / `bash` in `PATH` and fixed paths.
- When no `zsh` / `bash` is found, return `legacy-fallback`, keeping the old generic shell fallback behavior.

Windows:

- When the user explicitly selects Git Bash, that selection takes priority.
- When the user explicitly selects CMD, CMD takes priority.
- In automatic mode, Git Bash is resolved first.
- Git Bash discovery is provided by the Node-only discoverer in `@spark/shared/node`; the settings candidate enum and the CLI reuse the same rules, without changing settings fields, selection passing, caching or execution policy.
- Keep the original fixed-directory-first order, then check all Git candidates in PATH order. PATH entries have surrounding quotes stripped and empty entries skipped; when one Git has no companion Bash, continue to the next instead of treating the first Git's proxy directory as the only install directory.
- When the original rules find nothing, additionally check, in order: the system Program Files directories, `GIT_INSTALL_ROOT`, the Git for Windows registry `InstallPath` (HKCU/HKLM, 32/64-bit views), Scoop user/global roots and config, PATH `shims` root clues, and the Chocolatey PortableGit tools root. A newly added install root must have the companion `bin\\bash.exe`, `cmd\\git.exe`, `git-bash.exe`; only fixed candidates are read, no program probing is executed.
- File and install-record reads are async IO. Missing, invalid or unreadable install clues move on to other sources; the registry is queried only for explicit install keys, with a bounded execution budget and no retries. Candidates are deduplicated and kept in deterministic order; these reads do not run on non-Windows. Execution preparation checks the existing cancellation signal and close flag after the discovery await; once stopped, the shell-init snapshot helper process is not started, and the existing execution closeout still returns cancelled.
- Scoop roots cover `SCOOP`, `SCOOP_GLOBAL`, the `ROOT_PATH`/`GLOBAL_PATH` config, the current user's default directory and the `shims` parent directories in PATH. The Chocolatey tools root comes only from `ChocolateyToolsLocation` or the legacy tools-root variable. Existing install variables are read; no Spark path variables are added.
- Security boundary (CR-01): do not derive global Scoop / `tools\git` execution candidates from `ProgramData` or `SystemDrive`. These two kinds of shared directories participate in discovery only with explicit clues from install-root variables, user config, PATH or install records; empty, invalid or failed reads do not restore a default shared-directory fallback. The three companion files are only layout validation, not ownership, ACL or signature trust checks; `source=system` is an existing origin label and does not mean a trusted program. Only clue-less shared-directory probing is removed; no ACL framework, manual path entry or settings field is added.
- A normal PortableGit can be discovered through the install layout of a real Git or Git Bash launcher in PATH; arbitrary extracted directories without PATH, config, variables or install records are not guaranteed discovery. No disk scanning, no manual path entry, and no arbitrary WSL/Cygwin/MSYS2 `bash.exe` treated as Git Bash. `git-bash.exe` is only used for layout validation/path clues; what is actually returned is `bin\\bash.exe`.
- Regression coverage spans each install source, quoted and mixed-case environment keys, a previous Git without Bash followed by a usable one, invalid roots and record-read failures; the original explicit selection, CMD fallback and initialized-selection short-circuit behaviors are kept. App candidate lists are accepted with repeatable runtime scenarios in isolated layouts; the CLI tests first in the existing execution regression entry before implementing.
- When no Git Bash is found, return the CMD selection: `dialect=cmd`, `source=auto-detected`, `id=auto:cmd`, `path=ComSpec ?? "cmd.exe"`, `display.name=cmd.exe`, with the cmd provider. The launch form is the same as the original ComSpec fallback (`shell: <path>`, commands handed to cmd.exe as-is).
  - This used to return `legacy-shell` / `system shell`: the selection layer did not know the executor, and the execution layer read ComSpec separately. The model saw `Shell: system shell` and, with the tool named Bash, wrote bash-style commands, which cmd.exe does not recognize (ls, cat, head etc. appeared in 36-42% of next steps in the production frozen replay). Now the executor is decided once in the selection layer, and the model, permissions and Guarded all read the same selection.
  - Because the dialect becomes `cmd`, Guarded starts matching dangerous commands on these machines with CMD syntax (previously `legacy-shell` was always `unsupported`); read-only judgment, prefix rules, startup source and embedded search are the same as before.

## Prompt and caching

The model learns the current shell only through the environment bulletin; there is no separate shell reminder. For the bulletin rules see `apps/spark-cli/docs/design/v2/loop/meta-user-context.md`; the shell-related parts:

- Each request compares the current selection's `display.name` with the Shell of the most recent environment bulletin in history.
- The first bulletin is a full `# Environment`, with Shell being the current selection.
- Later, when the shell differs (usually a cold resume read a new setting), an `# Environment update` line ` - Shell: <new> (was <old>)` is appended; when the most recent bulletin's Shell is empty (old Windows sessions), `(was ...)` is not written.
- When Shell is `cmd.exe`, the CMD rules always go into the Shell line's parentheses: the full block writes `Shell: cmd.exe (<规则>)` (rules in parentheses), and an update switching to `cmd.exe` writes `Shell: cmd.exe (was <old>; <规则>)`. Other switches (including leaving `cmd.exe`) write only `(was <old>)`; when leaving `cmd.exe`, if the full block is resent, the Shell line also carries `(was cmd.exe)`. For the text and rationale see `apps/spark-cli/docs/design/v2/loop/meta-user-context.md`.
- Bulletins are persisted with the request and restored in place by hydration on cold resume, so only the most recent bulletin is compared: no repeated appending when settings are unchanged; every A → B → A change is announced. The already-sent history prefix stays unchanged across multiple cold resumes.
- system and tool definitions contain no shell; switching shells does not rewrite the already-sent prefix.
- Environment bulletins are input attachments and follow the same skip rule: if the first turn after cold recovery is a new-turn notification (`task_notification` / `subagent_reply`), the first request collects no input attachments, and a shell change is announced only in the next request after tool results. Within that one request the model may still write commands for the old shell while Bash already executes with the new one. cwd and other environment fields behave the same; no separate exception is made for shell.

`apps/spark-cli/packages/bootstrap/src/app/create-app.ts` lazily requests the Host candidates once at the unified user-execution boundary and the resume entry, and reuses that result for the app's lifetime. When the Host candidates are invalid or nothing is explicitly selected, the CLI runtime environment's `resolveEffectiveBashShellSelection()` resolves automatically. A runtime that already has a selection ignores the candidates.

deferred draft prewarm does not freeze the shell; it is read only before the first real user execution. desktop continuous, web-remote replayable, legacy/V4 prompt, goal external activity, expert workflow and script workflow must all go through the same app/runtime admission. A desktop-attached remote goes through the workspace-scoped Agent service request back to the desktop shared Host's local `SettingService`; mobile `/remote` reuses that Host. relay/main do not store the shell setting, and the remote `~/.spark/v2` is not the authoritative source for a desktop-attached workspace either.

- When an old Host returns `-32601` or the Agent has not connected to a Host and returns `-32020`, keep CLI automatic resolution; other protocol, resolver or transport errors fail as-is. Cold resume follows the same rule: in these two cases the user-chosen shell (such as CMD) does not take effect and the auto-resolved result is used instead, with the change announced to the model through the environment bulletin as usual. No per-send pull, settings broadcast, cache sync or Session-level setting snapshot is added here.

## Explore inheritance

Explore subtasks inherit the parent runtime's effective shell selection:

- The child prompt's `EnvInfo.shell` uses the parent selection's `display.name`.
- The child runtime's Bash tool execution also uses the same selection.

This keeps the Shell the model sees in Explore consistent with the real Bash execution path.

## Non-goals

- Do not expose absolute shell paths in provider-visible text.
- Do not copy the app-global shell setting into a remote-scoped setting; remotes read it once on demand through their shared Host.
- Do not let the Bash tool spawn an error directly when automatic resolution fails; a resolution failure keeps following the original generic shell fallback.
