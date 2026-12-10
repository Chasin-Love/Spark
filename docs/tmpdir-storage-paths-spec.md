# TMPDIR write consolidation spec

## Background

The system temp directory may have its permissions restricted by the host environment, a sandbox, or enterprise security policy. If Spark product main paths depend on writing to `TMPDIR` / `os.tmpdir()`, log export, feedback upload, clipboard image reads, checkpoint builds, or command output persistence will fail in some environments.

## Goals

- Apart from the Bash output exception below, controllable Spark temp/persisted files land under the data root, by default `~/.spark`.
- Bash output prefers the system temp directory; when the directory is unavailable, it falls back to the original output implementation under the data root.
- No historical files are migrated and old `TMPDIR` layouts are not scanned; existing output references still read through their actual paths.
- This change does not touch the remote asset fallback or the official iOS / Android simulator plugin paths.

## Path spec

| Scenario                  | New path                                                                                           | Lifecycle                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| forge-cli Bash persisted output | `<os.tmpdir()>/forge-bash-<random id>/<session>/<tool>-stdout.log`; degrades to `<storageRoot>/cli/exec` | Named temp file, follows foreground/background retention rules, accepts system cleanup |
| forge-cli clipboard images | `~/.spark/clipboard`                                                                              | Deleted after a single read                    |
| Log export staging        | `~/.spark/export-log-stage`                                                                        | Deleted after packaging; residue allowed on abnormal exit |
| Log export results        | `~/.spark/export-log`                                                                              | User-visible export results, kept by default   |
| feedback attachments and log bundles | `~/.spark/feedback`                                                              | Deleted after upload completes                 |
| Git checkpoint temp index | `~/.spark/git-checkpoint-index`                                                                    | Deleted after the checkpoint build completes   |
| Desktop editor icon conversion | `~/.spark/editor-icon`                                                                          | Deleted after a single conversion              |

## Constraints

- Business subdirectories must be prepared before writing; do not rely on `mkdtemp` to auto-create parents. When Bash's system tmp parent does not exist, degrade on `ENOENT`; never create the system tmp root itself.
- Short-lived directories must use a per-use unique subdirectory, cleaned in `finally` when done; Bash retained output is not deleted when the adapter closes.
- Failure cleanup must not affect the main flow's result. Bash tmp output is not yet included in App storage accounting or cleanup; the other directories keep their existing management scope.
- Bash's custom `SPARK_STORAGE_DIR` / `storageRoot` also serves only as a degradation location; other files still prefer the resolved `storageRoot`.
- The service / desktop side uses the existing data base dir semantics: defaulting to `~/.spark`, and to `{dataBaseDir}/.spark` when `SPARK_DATA_BASE_DIR` is configured.

## Bash output exception

Recursively searching the data directory would read the output file being written; search results then write back into the same file, forming a self-reference.
The main app and workflow sub-runtimes inject `bashOutputTempDir = os.tmpdir()` into the execution adapter.
Each adapter lazily and asynchronously `mkdtemp`s a private directory, reusing only successful creation results; direct calls without the option keep the old behavior.
Shell init snapshots, startup scripts, and non-Bash output keep using the original `outputRootDir`.

The output file must actually be created and opened; an `access` precheck is not allowed. Only the tmp preparation phase's
`EACCES`, `EPERM`, `EROFS`, `ENOENT`, `ENOTDIR`, `ENOSPC`, `EDQUOT` may degrade.
Degradation calls the original `<storageRoot>/cli/exec` file preparation logic; other errors and degradation failures end along the existing failure chain.
No path switching or rerun after the command starts. Degradation or directly searching tmp can still self-reference; that risk is not part of this fix's commitment.

The actual path is only published after file preparation completes. Foreground/background, monitoring, result, and file entries share that path and the already-open fd;
stdout/stderr keep writing directly into the same file, and the output encoding is parsed only once. Cancellation or closing during preparation must release the handle and forbid spawn.
Foreground small output and over-limit files keep best-effort cleanup, while large output and background files keep the retention rules; no unlink, no exit-time archiving,
no guarantee of readability after system cleanup or restart, and no change to the 5 GiB / 5 second soft thresholds.

## Non-goals

- No cleanup of existing `$TMPDIR/forge-*` residue.
- No change to the remote asset cache fallback.
- No change to the data directories of `apps/spark-cli/packages/ios-simulator-plugin` and `apps/spark-cli/packages/android-emulator-plugin`.
