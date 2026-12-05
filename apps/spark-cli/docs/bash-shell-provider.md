# Bash Shell Provider Current Implementation

Updated: 2026-11-17

This document was originally the implementation plan for the Bash execution form. The implementation is complete and has since been extended to Windows, runtime shell selection,
startup source and the embedded search prelude; what follows records the current facts, and is no longer a plan awaiting execution.

## Current Contract

Bash tool creation:

```ts
command: {
  mode: "shell",
  command: input.command,
  shellProfile: "posix-bash",
}
```

`shellProfile` is an internal profile of the execution port: only the Bash tool sets it, and generic shell, hooks and the configured runner
must not inherit it. For this profile the adapter resolves the real shell and tries to spawn directly with `shell: false`; when POSIX cannot find bash/zsh
it explicitly returns a `legacy-shell` selection and degrades to the old system shell (`/bin/sh`). Windows no longer produces `legacy-shell`.

## Shell Selection

```text
user-config selection (new sessions and cold resume both read the current settings)
  -> platform auto-detect
  -> POSIX: legacy system shell fallback; Windows: CMD on ComSpec
```

POSIX：

- `$SHELL` takes priority when it is bash/zsh and executable;
- otherwise, per the user's shell preference, look for bash/zsh in PATH and `/bin`, `/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin`;
  (see above);
- the provider sets `SHELL=<resolved path>`, `GIT_EDITOR=true`, and executes that binary directly.

Windows：

- the user explicitly chooses an available Git Bash or CMD;
- when not explicitly chosen, look for the default Program Files Git Bash, then infer from the location of `git.exe`;
- Git Bash uses `dialect=git-bash`, `shell=false`; CMD uses `dialect=cmd` and the cmd shell;
- a hand-picked CMD and the fallback below both have the display name `cmd.exe`;
- when no choice is available it returns an auto-detected selection with `dialect=cmd`, `path=ComSpec ?? "cmd.exe"`. The execution form is the same as the original
  ComSpec fallback; for the reason see `docs/runtime-tools/bash-effective-shell-snapshot.md`.

The provider injects only the generic variables listed above and variables named by Spark itself, and introduces no environment variables named after other products.

## Runtime selection

The shell is a setting read when the runtime initializes, not a global setting re-read on every Bash call:

- `bashShellSelection` is initialized before the first real user execution; a deferred draft can refresh the Environment context before the first send;
- cold resume also reads the current settings, and does not restore the shell from when the session was created; the selection is not persisted;
- no hot update while the runtime is alive; a shell setting change takes effect immediately for new sessions, and for existing sessions at the next cold resume;
- a shell change is announced to the model through an environment notice: ` - Shell: <new> (was <old>)`, written to the store with the request, restored in place on cold resume,
  and not appended again.

The workspace path/identity does not take part in the shell identity; actual executable availability is judged by the Agent runtime environment. A remote session
therefore uses the remote machine's shell, not the desktop local `$SHELL`.

## Startup source and embedded search

`bash-startup-script.ts` applies only to the `posix-bash` profile:

- materialize a 0600 source script in the session `bash-startup/` directory of Spark storage;
- convert Git Bash paths to a format it can read;
- optional leading sources and the embedded search prelude are sourced in order with `. <quoted path>`;
- the CMD/legacy dialect does not inject a POSIX source;
- the script file name contains a content hash, and identical content is reused.

This chain is used to put the bundled bfs/ugrep and other search preludes into the actual Bash environment, without changing the model-visible command,
and without turning generic execution into Bash.

## cwd persistence

`captureCwdAfterSuccess` for foreground Bash continues to be implemented by the cwd capture plan of the execution adapter:

```text
prepare command
  -> apply startup sources
  -> wrap cwd capture
  -> resolve shell provider
  -> spawn
  -> read resolvedCwd on exit 0
  -> runtime.setWorkingDirectory
```

Background Bash clears the cwd capture at start and does not update the session cwd. The shell provider must not set up a second cwd file or
move cwd persistence into the core handler.

## Current Code and Tests

- `packages/contracts/src/interfaces/execution.port.ts`
- `packages/core/src/tool/handlers/bash.ts`
- `packages/core/src/runtime/methods/session-shell-environment.ts`
- `packages/adapters/src/exec/bash-shell-provider.ts`
- `packages/adapters/src/exec/bash-startup-script.ts`
- `packages/adapters/src/exec/cwd-capture.ts`
- `packages/adapters/tests/exec.test.ts`
- `packages/adapters/tests/bash-startup-script.test.ts`
- `packages/core/tests/bash-handler.test.ts`

Tests cover POSIX bash/zsh syntax, Windows Git Bash/CMD, fixed directories and PATH fallback, legacy fallback, env
overlay, cwd capture, background behavior, startup source, cold resume reading the current shell and announcing the change, and that generic
shell does not read the Bash profile.

## Boundaries

- The shell provider does not promise all the interactive behavior of the user's rc/profile; startup arguments and source policy follow the adapter tests.
- The provider-visible behavior contract of the Bash tool follows `apps/spark-cli/docs/design/v2/tool/04-bash.md`; this file only describes
  selection/execution architecture。
