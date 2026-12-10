# Edit Tool

## Positioning

`Edit` performs an exact string replacement on a file.

## Input contract

The `Edit` input is a strict object:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `file_path` | `string` | Yes | The absolute path to modify |
| `old_string` | `string` | Yes | The original text to replace |
| `new_string` | `string` | Yes | The replacement text, which must differ from `old_string` |
| `replace_all` | `boolean` | No | Whether to replace all matches, default `false` |

Design requirements:

- The model must use `Read` at least once in this conversation before calling `Edit`. The current runtime's read cache guard has not landed, but the provider-visible prompt must express this constraint first, so the model does not write blindly.
- `old_string` must come from the real file content in the `Read` output, and must not carry the line number prefix.
- The current `Read` model-visible format is `<lineNumber>: <fileContentLine>`; when copying from a Read result, the model must drop the line number, the colon and the first space, and keep only the real content after them. If the real content itself starts with a tab or spaces, they must be kept as is.
- `Edit` must accept the old `Read` output format `<lineNumber>\t<fileContentLine>`, as a fallback for historical conversations, log replay and a model copying an old result.
- When the model edits text copied from Read output, it must keep the exact indentation, tabs, spaces and context of the content after the line number prefix.
- What `Read` shows the model, `Edit` matching and diff generation all use LF logical content; for a Windows CRLF file the filesystem adapter records `lineEndings=CRLF` on read and restores CRLF on write-back. The model does not need to, and should not, hand-write `\r\n` in `old_string`.
- `old_string` and `new_string` are both Unicode logical text copied or derived from the `Read` result. The filesystem adapter is responsible for decoding legacy encodings such as GB2312 / GBK / GB18030 and writing back in the original encoding; the model should not transcode first through Bash, Node, Python, iconv or sed and then edit.
- `Edit` takes exact matching as its first priority. Only when exact matching fails may a conservative compatibility matcher be enabled; every matcher must return the real old string in the file, and the final candidate must be unique.
- Allowed compatibility matchers include: quote normalization, line number prefix stripping, per-line trim, common indentation difference, literal escape `\n` / `\t` / `\r` normalization, and first/last anchor block matching. Open-ended semantic guessing, AST guessing or cross-file search and replace must not be done.
- With `replace_all=true`, only strategies that do not widen the match range may be used: exact, quote normalization, line number prefix stripping and literal escapes; per-line trim, indentation flexibility or block anchors must not be used for bulk replacement.
- When a compatibility matcher hits, the structured output must record `matchStrategy`, for logs, traces and later diagnosis.
- `old_string` is required to be unique in the file by default; if it is not unique, `Edit` must fail, and the model should enlarge the context to make `old_string` unique, or explicitly set `replace_all`.
- `replace_all` is for replacing and renaming the same string across a file, for example renaming a variable.
- Multiple replacements must explicitly set `replace_all`.
- Always prefer editing existing files in the codebase; do not create new files unless the user explicitly asks. The current Spark `Edit` rejects an empty `old_string`, and creating a new file should use `Write`.
- Only add emoji to a file when the user explicitly asks.

## Output contract

Output:

| Field | Type | Description |
| --- | --- | --- |
| `filePath` | `string` | The path edited |
| `oldString` | `string` | The old string actually matched |
| `newString` | `string` | The new string |
| `originalFile` | `string` | The full content before the edit |
| `structuredPatch` | `Hunk[]` | Diff hunks for display |
| `userModified` | `boolean` | Whether the user changed the proposed change in the permission UI |
| `replaceAll` | `boolean` | Whether all matches were replaced |
| `gitDiff` | optional object | In a remote scenario a git diff may be attached |

The model-visible result only confirms the file was updated; if `replaceAll` is true, it says all matches were replaced.

Current minimal implementation requirements:

- `structuredPatch` must be generated after a successful edit from the content before and after the edit, for TUI and debug event display.
- The TUI shows only a limited number of lines of red/green diff preview: a line number gutter, `+`/`-` marks and full-line red/green backgrounds rendered per hunk line; this UI projection is not used as a basis for model flow decisions.
- The TUI default title is `Edit <path>`. `<path>` is shown relative inside the current workspace and kept absolute outside the workspace; the result area does not repeat `file_path`, `replace_all`, `diff: ... (+n -n)` or `@@ ... @@`.
- The TUI diff preview is rendered by the TUI internally consuming the structured hunks: a narrow screen shows a unified single column of line numbers, a wide screen shows a split multi-column view. Syntax highlighting uses Shiki: infer the Shiki language from the file path, tokenize the changed/context lines, and convert the token foreground colors into OpenTUI `StyledText` chunks; the full-line red/green background, line number gutter and `+`/`-` marks keep using the TUI theme tokens. A language Shiki does not support, a load failure or a highlight timeout must degrade to a plain-text diff. Line numbers serve only human audit and do not enter the model-visible result.
- The first-version TUI preview has no word diff, editing inside the permission dialog or full review UI; these capabilities need a separate spec and tests.
- The diff display is a UI projection of `tool_call_result`; it does not replace the `EditOutput` contract and is not used as a basis for model flow decisions.

## Behavior semantics

Core flow:

1. Expand the path and normalize it to an absolute path; the current version does not hard-reject paths outside the workspace, and the filesystem permission adapter will later take over the ask/deny policy for edits outside the workspace.
2. Refuse to write secrets into team memory.
3. Refuse `old_string === new_string`.
4. Check the edit deny rules.
5. For a UNC path, skip early I/O and leave it to permission handling.
6. stat to prevent OOM from an oversized file, with an upper limit of 1 GiB.
7. Read the file bytes through `FileSystemPort.readTextFile`; the adapter infers the text encoding from the BOM, UTF-8 validation and legacy Chinese encoding detection, and returns the LF-normalized Unicode logical content plus the original `encoding` and `lineEndings` metadata.
8. The current Spark rejects an empty `old_string`, to avoid an implicit insertion into an existing file; creating a new file or a full rewrite uses `Write`.
9. The behavior of creating a file when the file does not exist and `old_string` is empty is not exposed by Spark for now; if support is needed later, the `Write/Edit` boundary and tests must be updated first.
10. A `.ipynb` file is rejected, with a hint to change the notebook JSON with a shell command or script (Spark has no notebook editing tool).
11. An existing file must have been fully `Read` before.
12. When mtime changed, if the full read cache content is still the same it may continue; otherwise the stale edit is rejected.
13. First use exact, then quote normalization and the restricted compatibility matchers to find the actual string.
14. Reject when there is no match or a non-unique match; if the fallback has more than one candidate it must also be rejected, and the tool must not guess a position for the model.
15. Do extra validation on settings files.
16. Generate the patch, and when calling `FileSystemPort.writeTextFile` pass back `encoding` and `lineEndings`, writing back in the original encoding and newline style; if `new_string` cannot be encoded into the original encoding, the tool must fail without writing.
17. Notify LSP and the IDE.
18. Update `readFileState`.

## Permission model

`Edit` and `Write` share the filesystem write permission. It is a write tool and not concurrency-safe.

Extra requirements:

- `preparePermissionMatcher` matches wildcards by file path.
- `toAutoClassifierInput` uses `file_path` and `new_string`, for automatic permission classification.
- Session-scoped exceptions for `.claude`, settings and dangerous paths need to be handled in the permission layer, not scattered inside the tool.

## Validation and errors

The error code semantics can be summarized as:

| Scenario | Meaning |
| --- | --- |
| Secret check fails | Writing sensitive content is refused |
| Old and new strings are identical | No change |
| deny rule | Permission denied |
| Target does not exist and the old string is non-empty | File does not exist |
| Target exists and the old string is empty | Cannot create, the file already exists |
| notebook | A dedicated notebook edit is needed |
| Unread or partial read | Must be read in full first |
| mtime/content changed | stale edit |
| old string not found | Match failed |
| Multiple matches without replace_all | Ambiguous replacement |
| File too large | Exceeds the edit size limit |
| Empty `file_path` | The path must not be empty |
| Unsupported encoding, or the new content cannot be encoded | Refused, and the original file is kept unchanged |

Spark should give these errors stable codes, to avoid depending on English text to decide flow. When the Edit handler finds
an anticipated rejection at its original check position, it returns `{ result:false, errorCode, message }` and does not pass it with `throw` to the executor;
the success path, the number of reads and the execution order are unchanged. The executor assembles the structured error generically, and wraps
`<tool_use_error>` only around the provider-visible `modelContent`; the UI, logs and structured error keep the bare
message。

numeric error codes, fixed as: no change `1`, file already exists and
`old_string` is empty `3`, file does not exist `4`, Notebook `5`, not fully read `6`, stale `7`,
not found `8`, non-unique `9`, file too large `10`. I/O faults, cancellation or an expected revision conflict are still
execution exceptions and keep going through the generic exception path. Spark path policy additionally rejects an empty `file_path`; the Edit
handler returns the local stable error code `13` and the existing
`Tool path must not be empty` wording before entering the shared path resolution, so that a shared exception cannot bypass Edit's provider error envelope.
These numeric codes are exported uniformly by the Edit tool contract, and the handler no longer maintains a second private mapping, so that the
provider error and the public tool contract do not drift apart in later changes.

### Wording the model sees (2026-11-14)

| Condition | errorCode | Wording |
| --- | --- | --- |
| `.ipynb` | 5 | `File is a Jupyter Notebook. Edit does not change .ipynb files; change the notebook JSON with a shell command or script instead.` |
| File too large | 10 | `File is too large to edit (<actual size>). Maximum editable file size is 1GB.` |
| The file cannot be read as UTF-8 or GB encoding (the adapter's `unsupported`) | 15 | See below |
| old_string not found, and old_string contains a `\uXXXX` escape | 8 | The original sentence plus one more line `(note: Edit also tried swapping \uXXXX escapes and their characters; neither form matched, so the mismatch is likely elsewhere in old_string. Re-read the file and copy the exact surrounding text.)` |

Wording of the encoding error:

```text
File is not valid UTF-8 or a supported legacy encoding (GB2312, GBK, GB18030), or it is binary. Edit and Write never convert a file's encoding on their own, so nothing was written. If the file is text, make the change with a shell command that reads and writes it in its own encoding (iconv, or PowerShell Get-Content/Set-Content -Encoding), or ask the user whether to convert it to UTF-8 first. To replace the whole file with new UTF-8 text anyway, delete it first, then Write it.
```

- The size uses one decimal place with a trailing `.0` removed (`1536 bytes -> 1.5KB`), the same as the Read PDF summary; the limit is still 1GB. When the file is only
  slightly over the limit and the formatted size equals `1GB`, the byte count is written in the parentheses instead (`(1073741825 bytes)`), so that "(1GB)… limit 1GB" does not appear.
- The escape note is appended only when old_string contains `\uXXXX`: the matcher only replaces the `\uXXXX` in old_string with characters and then searches
  (`unicode_escape_normalized`), and does not replace characters with escapes to search, so the sentence is not added when there are only non-ASCII characters and no escape.
- The original wording respectively mentioned a `NotebookEdit` tool that does not exist, hard-coded the size as `(1GB)`, and the encoding error was untagged
  `Unsupported or binary text encoding: <path>`。

## Spark design conclusions

## Implementation status (2026-05-08)

| Capability | Status | Notes |
| --- | --- | --- |
| Basic exact replacement | implemented | The current `Edit` performs the `old_string` -> `new_string` replacement through `FileSystemPort` and generates `structuredPatch`. |
| Relative path resolved by session cwd | implemented | The current path resolution does not depend on the host process cwd. |
| Hard block on paths outside workspace | disabled | The current version only normalizes paths and does not reject edits outside the workspace in core path-policy; the reason is that a subagent needs to operate on external repos or files per user instruction, and fine-grained ask/deny will later converge into the filesystem permission adapter. |
| Model-visible usage guidance | implemented | Guidance added: `Read` first, no line number prefix, keep indentation, unique match by default, explicit `replace_all` for multiple replacements, prefer editing existing files, and add emoji only when the user explicitly asks. |
| Model-visible short result | in progress | This round serializes a successful `Edit` result as a short confirmation text, and the full original text and diff are not fed back to the model directly. |
| read-before-edit | missing | The current runtime does not yet require a prior full `Read`, so it cannot distinguish unread, partial read and stale edit. |
| Uniqueness check | implemented | With `replace_all=false` it currently rejects multiple matches, asking the model for a more specific `old_string` or an explicit `replace_all`. |
| quote normalization | implemented | When `Edit` fails to match, it tries curly quote normalization, and keeps the file's original curly quote style in `new_string`. |
| line-number prefix compatibility | implemented | `Edit` can strip a `<lineNumber>: ` or historical `<lineNumber>\t` view prefix the model carried in by mistake. |
| indentation fallback | implemented | On an exact miss, with a unique candidate, it can tolerate common indentation, leading/trailing whitespace or literal `\n` / `\t` copying differences. |
| CRLF / UTF-16LE / legacy Chinese encoding / original newline preservation | in progress | `FileSystemPort` returns LF logical content, the original encoding and line ending metadata; `Edit` matches in LF space and writes back in the original format. |
| empty `old_string` create semantics | partial | An empty `old_string` is currently rejected explicitly, to avoid an implicit insertion from JS includes/replace; creating a new file through `Edit` is not supported for now, and creation should use `Write`. |
| notebook/settings/secret validation | missing | `.ipynb` is not yet rejected and settings/team memory safety validation is not yet done. |
| Stable business errors | implemented | The handler returns a fixed numeric `errorCode + message` at the existing check position; the executor assembles the provider error generically, without changing the success path. |

This round lands the model guidance, the short result serialization and the multi-match rejection for `replace_all=false`; the read cache, stale guard, encoding fidelity and structured errors will be added in later stages.

`Edit` is Spark's core NL-to-code mutation primitive. The implementation must put verifiability first:

- Exact matching and uniqueness of `old_string` are the core contract; compatibility matchers may only correct format errors when the model copies text from the Read view, and must not freely guess the edit position for the model.
- Structured patch editing is handled by `ApplyPatch`, and patch semantics must not be stuffed into `Edit.old_string`.
- The edit-after-read constraint must share the cache structure of `Read`.
- Write-back must keep the original encoding and newline style; `Edit` does not guess the host system EOL, but consumes the `lineEndings` metadata of `FileSystemPort`.
- File reads, stale validation and write-back must go through `FileSystemPort`, and the core handler must not call Node `fs` directly.
- The permission UI should show the diff and allow the user to reject or modify the proposal.
- Tests must cover indentation, CRLF, UTF-16LE, GB2312/GBK/GB18030, duplicate matches, quote normalization, stale edit, failure on unencodable characters and settings file protection.
