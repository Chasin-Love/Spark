# Write Tool

## Positioning

`Write` creates a file or fully overwrites a local file.

## Input contract

The `Write` input is a strict object:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `file_path` | `string` | Yes | The path to write; a relative path is resolved against the session cwd, and an absolute path is normalized and passed straight to the file system adapter |
| `content` | `string` | Yes | The full file content |

Design requirements:

- `Write` writes the full content; it is not a patch.
- The runtime normalizes `file_path` to an absolute path; a relative path is based on the session cwd and must not implicitly use the adapter's host process cwd.
- An existing file must be `Read` before it is modified.
- When modifying an existing file, `Edit` is preferred, since `Edit` passes only diff semantics.
- When overwriting an existing text file, `Write` must reuse the original `encoding` and `lineEndings` metadata returned by `FileSystemPort.readTextFile`, preferring to keep legacy encodings such as GB2312 / GBK / GB18030; a new file defaults to UTF-8.
- If the full content to write contains characters the original encoding cannot represent, the filesystem adapter must fail and keep the original file; silently replacing with `?` or writing corrupted bytes is not allowed.
- The model should not create documents or a README by default unless the user explicitly asks.

## Output contract

Output:

| Field | Type | Description |
| --- | --- | --- |
| `type` | `create | update` | Whether it is a new file or an overwrite of an existing one |
| `filePath` | `string` | The path written |
| `content` | `string` | The content written |
| `structuredPatch` | `Hunk[]` | Diff hunks for display |
| `originalFile` | `string | null` | The original content, `null` for a new file |
| `gitDiff` | optional object | In a remote scenario a git diff may be attached |

The model-visible result is short text:

- Create: the file was created.
- Update: the file was updated.

The full content and diff are left to the UI, audit and artifacts, and are not stuffed directly into the model response.

Current minimal implementation requirements:

- `structuredPatch` must be generated after a successful write, for TUI and debug event display.
- The TUI shows only a limited number of lines of red/green diff preview: a line number gutter, `+`/`-` marks and full-line red/green backgrounds rendered per hunk line; this UI projection is not treated as a model-visible contract.
- The first-version TUI preview has no syntax highlighting, word diff, editing inside the permission dialog or full review UI; these capabilities need a separate spec and tests.
- The model-visible result still goes through result budget serialization; the UI diff display is an extra projection and business logic should not parse it back.

## Behavior semantics

Core flow:

1. Expand a relative path against the session cwd and normalize it to an absolute path.
2. The current version does not hard-reject paths outside the workspace and keeps only absolute path normalization; the filesystem permission adapter will later take over the ask/deny policy for writes outside the workspace.
3. Locate the parent directory.
4. Run a secret check on the content, especially for team memory files.
5. Check the edit deny rules.
6. If the file already exists, require that the file was fully read before.
7. Prevent a stale write through mtime and the read cache.
8. Create the parent directory.
9. Optionally record file history, for undo or audit.
10. Synchronously read the current file again and confirm it was not modified concurrently.
11. Write the full content in the original encoding; Spark currently passes the existing file's `lineEndings` metadata back to the adapter to keep the existing newline style. When it cannot be encoded into the original encoding it fails, and does not degrade to a lossy replacement.
12. Notify LSP and the IDE that the file was updated.
13. Update `readFileState` to the new content and the new mtime.
14. Return the create/update result and the diff for display.

## Permission model

`Write` is a write tool, and by default it is neither read-only nor concurrency-safe.

Permission decisions come from the unified filesystem write permission:

- Edit deny rules come first.
- Internal editable paths such as plan and scratchpad can be allowed directly.
- Sensitive directories such as `.claude/**` may bypass the safety check only through session-scoped exception rules.
- Dangerous files, dangerous directories, Claude settings and suspicious Windows paths go to ask.
- In `acceptEdits` mode, writes inside the workspace can be allowed.
- An explicit edit allow can allow.
- Default is ask, with an `acceptEdits` or add-working-directory suggestion.

Spark should classify both create and update as a `workspace` side effect, and explicitly declare that an existing file may be overwritten.

## Validation and errors

Failure paths include:

- The team memory secret check fails.
- The path hits an edit deny rule.
- The existing file was not read before.
- The existing file was read only as a partial view.
- The file was modified after the last read by the user, a formatter or a linter.
- A UNC path does no early I/O and is left to permission handling.
- File system errors during the write bubble up.

These errors should keep the original cause. Failures the handler can anticipate are distinguished by a numeric `errorCode` (see the next section); permission denials go through the permission chain,
and file system I/O errors are thrown as they are; none of them is in the table below.

### Wording the model sees (2026-11-14)

The failures below are returned by the handler as `{ result: false, errorCode, message }`, and the executor wraps them in `<tool_use_error>…</tool_use_error>`;
the App shows the original text without the tag. The checks are all in the handler, after permissions, and the timing is unchanged. `<file_path>` is the value the model passed in.

| Condition | errorCode | Wording |
| --- | --- | --- |
| The existing file was not read; or the latest view is a partial view (Read returned only one page, compaction restored only a reference, or MEMORY.md injected into context after truncation) | 2 | `File has not been read yet. Read it first before writing to it.` |
| Modified after the read | 3 | `File has been modified since read, either by the user or by a linter. Read it again before attempting to write it.` |
| The target is a directory | 17 | `<file_path> is a directory, not a file. To create a file inside it, include the file name in file_path.` |
| The target exists but is not a regular file | 18 | `<file_path> exists but is not a regular file (a device, FIFO or socket). Write only creates or overwrites regular files.` |

For a truncated and injected MEMORY.md, the message does not separately say "only the beginning was seen, use Edit instead": Spark's Edit likewise requires a full read first (03-edit.md), and following that sentence
would fail once more; "Read first" holds for both Write and Edit.
A directory and a non-regular file used to return the file system layer's `Cannot read directory as text file: <path>` / `Cannot read non-file path as text: <path>`,
and the model could not tell that `file_path` was wrong. When the encoding of an existing file cannot be read, a file system error is still thrown, with the wording unchanged.

Reason for the fix: these failures used to be thrown exceptions without `<tool_use_error>`; the same kind of Edit failure always carried the tag, so the two tools were inconsistent.

## Spark design conclusions

## Implementation status (2026-05-08)

| Capability | Status | Notes |
| --- | --- | --- |
| Basic create/overwrite | implemented | The current `Write` reads the original content through `FileSystemPort`, writes the full content and generates `structuredPatch`. |
| Relative path resolved by session cwd | implemented | The current path resolution does not depend on the host process cwd. |
| Hard block on paths outside workspace | disabled | The current version only normalizes paths and does not reject writes outside the workspace in core path-policy; the reason is that a subagent needs to operate on external repos or files per user instruction, and fine-grained ask/deny will later converge into the filesystem permission adapter. |
| Model-visible usage guidance | in progress | This round adds guidance: `Read` before modifying an existing file, prefer `Edit` for existing files, and do not proactively create documents. |
| Model-visible short result | in progress | This round serializes a successful `Write` result as a short confirmation text, leaving the full content and diff only to the structured output / UI projection. |
| existing file read-before-write | missing | The current runtime does not yet require an existing file to be fully `Read` first. |
| stale write protection | partial | It currently relies on the single read-write protection of `FileSystemPort.writeTextFile(expectedRevision)`, but lacks the read-cache based unread, partial read and mtime/content comparison. |
| file history / LSP / IDE notification | missing | The file history record and editor notification chain are not wired in yet. |
| secret/settings/dangerous path validation | missing | It currently relies mainly on the generic path policy and permission declarations, and does not yet cover special-file safety validation. |

This round lands only the model guidance and short result serialization; the read cache, stale guard and safety validation will be added in later stages.

`Write` cannot be a thin shell around a direct `fs.writeFile`. It needs to become a controlled file mutation pipeline:

- The business layer only submits a `WriteFileIntent`.
- `FileMutationService` is responsible for read cache validation, mtime/content comparison, diff generation, history and LSP notification.
- `FileSystemPort` is responsible for mkdir, stat, read and atomic write.
- `FileSystemPort` is the write capability boundary; both Node local writes and the Spark app-server `fs/write_text_file` must implement the same contract.
- `PermissionPort` is responsible for workspace, dangerous path, mode and rule decisions.
- After a successful write the read cache must be updated, otherwise the next `Edit` would misjudge stale.
- Tests must cover unread writes, partial read, mtime false positives, creating a file that does not exist, path permissions and newline preservation.
