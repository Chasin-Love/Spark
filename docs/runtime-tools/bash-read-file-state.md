# Bash Read File State Runtime Contract

## Background

The current active path does not rely on `# Using your tools` to require the model to Read first; instead the Bash runtime maintains a read-state producer: conservatively identified simple read-like Bash commands write file contents into readFileState, so the read-before-write guard of later Edit/Write considers the file already read.

## This Round's Scope

- Support conservative read-state backfill for Bash `cat`, `head`, `tail`, `sed -n`, `grep`/`egrep`/`fgrep`; no backfill when Bash stdout or the FileSystemPort file read result is truncated.
- Support `staleReadFileStateHint` after a Bash write-like command modifies an already-read file.

## Out of Scope

- No seed read state.
- No NotebookEdit.
- No changes to the prompt or the provider-visible tool list.
- No persistence of Bash-produced read-state metadata.

## Runtime Order

1. The Bash foreground command finishes running.
2. The runtime first constructs the normal `BashOutput`.
3. If the command is a write-like command, scan the readFileState existing before execution; if an mtime advanced after Bash started, append a stale hint; the hint copy shows the first 5 paths relative to cwd, appending `and N more` beyond that, using `file/files` singular/plural.
4. If the command is a conservatively identified read-like Bash command and Bash stdout was not truncated, the runtime re-reads the real file from FileSystemPort and writes it into readFileState; if the FileSystemPort read result is truncated, backfill is skipped too, avoiding pretending a full file the model never saw was read.
5. background, image output and interrupted produce no stale hint and no read-state backfill.
6. A provider-error that is not a semantic failure is treated as a shell error, producing no stale hint and no read-state backfill; `grep`/`egrep`/`fgrep` backfill only on exit code 0.
