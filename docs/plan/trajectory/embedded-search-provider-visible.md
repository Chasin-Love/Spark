# Embedded Search Branch

## Goal

Spark enables the embedded search branch by default: provider-visible hides direct Glob/Grep by default and the prompt guides Bash `find` / `grep`; the runtime layer takes over `find` / `grep` via a Bash prelude.

Windows CMD and the legacy shell fallback do not enable the embedded branch for now, falling back to direct Glob/Grep, avoiding provider-visible copy claiming a Bash function exists while the runtime cannot inject it.

## Branch Target Behavior

- Enter the embedded search branch when the embedded search gate is on and Bash is available.
- Bash initialization injects `find` / `grep` functions executed by the embedded search backend (dispatched to `bfs` / `ugrep` in the bundled form).
- The shell snapshot checks `rg` availability: only when no system `rg` is found even after `unalias rg` is an embedded `rg` function or alias added. `rg` is a fill-in when missing, not a forced shadow like `find` / `grep`.
- The `grep` function adds `-G --ignore-files --hidden -I` via `ugrep` by default, excluding `.git/.svn/.hg/.bzr/.jj/.sl`; on `-*-filter*`, `-*-pager*`, `-*-view*`, `-*-format-open*`, `-*-config*`, `---*`, `-@*`, `-*-save-config*` it bypasses back to the system `grep "$@"`.
- The shell functions check whether the internal binary is executable and degrade to the system `find` / `grep "$@"` when unavailable.
- On Windows, embedded search functions are injected only in POSIX shells like Git Bash/MSYS/Cygwin; on `msys` / `cygwin` / `win32` the call uses the `ARGV0=... "<binary>"` form, avoiding depending on `exec -a`.
- The Windows shell snapshot converts host paths of the internal binary, snapshot file, cwd capture file etc. into Git Bash-recognizable `/c/...` or `//server/...` forms, and filters out Git Bash's auto-generated `winpty` aliases.
- Under the embedded branch, provider-visible `tools[]` does not expose direct `Glob` / `Grep`.
- Under the embedded branch, the Bash description's avoid list does not contain `find` / `grep`; the exact remaining items are ``cat``, ``head``, ``tail``, ``sed``, ``awk``, or ``echo``.
- Under the embedded branch, the Explore prompt uses:
  - `Use \`find\` via Bash for broad file pattern matching`
  - `Use \`grep\` via Bash for searching file contents with regex`
- Under the embedded branch, the Plan prompt uses ``find``/Glob, ``grep``/Grep, and Read to find patterns/conventions.
- The Glob/Grep direct tool description has separate short/long prompt branches chosen by model; that is not the same as the embedded search gate.
- The embedded branch's provider-visible request is evidenced by contract tests; the direct branch's short Glob/Grep description is verified by a dedicated contract baseline separately.

## Spark Implementation Strategy

The implementation splits into three layers:

- branch capability: the model-aware `evaluateEmbeddedSearchBranchCapability` / `resolveEmbeddedSearchBranchCapability`, shaped after the MCS capability helpers. The current default global flag is on; later the same function can decide enablement per model or runtime gate.
- Bash prelude builder: generates the `find()` / `grep()` shell functions per backend, and adds an `rg()` function when the user environment lacks `rg`.
- embedded search backend: the first version uses `internal-cli` to transparently forward to the host environment's real `find` / `grep`; it can later switch to `argv0-dispatch` (a single binary dispatching to `bfs` / `ugrep` by `ARGV0`).

## Current Implementation Boundaries

- The capability helper lives in `apps/spark-cli/packages/core/src/embedded-search/capability.ts`, shared by runtime and the tool executor, avoiding the tool layer reverse-depending on runtime helpers.
- bootstrap injects the `internal-cli` backend by default; `SPARK_EMBEDDED_SEARCH_COMMAND` can override the phase-one backend command.
- `internal-cli` does not hand-write a subset parser of `find` / `grep` arguments; it passes through argv, stdin, stdout, stderr and exit code by default, avoiding the Spark shim rejecting real arguments the model generated.
- `internal-cli rg` reuses the `ripgrep` WASM dependency to execute real `rg` arguments, and is only filled in by the prelude when no usable `rg` exists in the shell; it is not a replacement for `grep`, nor does it change the `Grep` tool's provider-visible contract.
- The `grep` shell function first bypasses back to the system `grep "$@"` per the bypass list above; `internal-cli grep` keeps the same bypass set, so directly calling the backend still mixes in no default arguments.
- `internal-cli`'s `grep` implements the embedded branch's default noise control at low cost: in non-special-argument scenarios it prepends `-G -I --exclude-dir=.git --exclude-dir=.svn --exclude-dir=.hg --exclude-dir=.bzr --exclude-dir=.jj --exclude-dir=.sl`.
- The provider-visible embedded search branch is independent of shell prelude support; even when the shell selection is CMD, main and Explore still hide direct Glob/Grep per the embedded branch.
- Runtime Bash prelude injection is on by default for POSIX shell selections and Windows Git Bash; CMD / legacy shell fallback gets no POSIX functions injected.
- The adapter's Git Bash prelude path conversion is used when the Git Bash prelude is injected, ensuring the backend command and Windows absolute-path arguments are converted to Git Bash paths.
- By default, main and Explore's runtime provider-visible tools do not expose direct Glob/Grep under the embedded branch; they return to direct Glob/Grep only when the embedded branch is off or Bash is unavailable.
- A Bash request carries `bashPrelude` only when `embeddedSearch.enabled === true`, a backend exists, and the session shell selection supports runtime prelude injection.
- The Bash prelude's `internal-cli` backend first checks whether the backend command is executable; if unusable, the shell functions degrade to the system `find` / `grep "$@"`.
- `argv0-dispatch` is reserved in the prelude contract with the full `ugrep -G --ignore-files --hidden -I --exclude-dir=...` default arguments; the current default is still `internal-cli`.

## Provider-visible Tool Contract Boundaries

This round takes the provider-visible tool contract tests as the baseline, not locally exported request records; exported provider-visible fixtures serve only as regression evidence. Tools inside the sorting partition are ordered by `name.localeCompare(...)`, and direct `Glob` / `Grep` are skipped in the embedded search branch's candidate list.

This round only adjusts the provider-visible surface Spark already supports:

- `AskUserQuestion`: update the provider-visible input schema.
- `Bash`: use the embedded search branch's short description; that branch's avoid list does not contain `find` / `grep`, and the timeout copy uses default `120000` and max `600000`. The runtime timeout default is out of scope this round.
- `Read`: add no provider-visible parameters Spark does not support, such as `pages`; only update the short prompt text for capabilities Spark already supports.
- `EnterPlanMode`: use the short prompt. In the embedded search branch the exploration-tool copy uses ``find``/Glob, ``grep``/Grep, Read.
- `ExitPlanMode`: keep that Spark currently has no plan file system and the schema still requires the model to pass a `plan` parameter; within this boundary use the short prompt structure and semantics.
- `WebFetch`: use the short prompt.
- `WebSearch`: update the provider-visible input schema.
- Tool order: the sorting partition only contains tools Spark has registered; tools inside the partition (including ones brought in by local convention) are ordered by `name.localeCompare(...)`, and the rest are appended at the end in their locally registered/filtered relative order.

`TodoRead` / `TodoWrite` are brought into the sorting partition by local convention and ordered by their own names; this does not map to `Task*` sorting slots, nor does it mean Spark has implemented `Task*`'s id-based task-store semantics.

## Implementation Tradeoffs

- The current gate does not distinguish provider/source/variant; it is uniformly treated as enabled.
- The embedded branch's first version does not use `ARGV0=bfs/ugrep` self-dispatching binaries, instead lowering implementation cost through the `internal-cli` backend; argument capability is undiscounted, following the host's real `find` / `grep`, with low-cost `grep` default exclusions, `-I`, `-G`, special-argument bypass and prelude fallback filled in.
- `internal-cli` is an implementation strategy, not an architectural fact; the public boundary is named `EmbeddedSearchBackend`.
- CMD intentionally takes the non-embedded/direct branch for now. Supporting non-POSIX shells like PowerShell/CMD later needs a separate design of provider-visible wording and a runtime shim; the Bash function prelude cannot be reused.
- Spark adds no `Cron*`, `EnterWorktree`, `ExitWorktree`, `LSP`, `NotebookEdit`, `ScheduleWakeup`, `Task*`, `Workflow` default registrations for now.
- `ExitPlanMode` does not implement a plan file reading system for now, so the prompt explicitly requires the `plan` argument.
