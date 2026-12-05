# ApplyPatch Tool

## Positioning

`ApplyPatch` is a structured file patch tool, used for verifiable edits with multiple lines, multiple hunks or multiple files. It is not a free-text script, and not a shell command.

## Input contract

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `patch_text` | `string` | Yes | The complete patch text, which must contain `*** Begin Patch` and `*** End Patch` |

Supported file operations:

- `*** Add File: <path>`: add a file, and the following content lines must start with `+`.
- `*** Update File: <path>`: update an existing file, with one or more following `@@` hunks describing local changes.
- `*** Move to: <path>`: immediately after the Update header, writes the updated content to the new path and deletes the old path.
- `*** Delete File: <path>`: delete an existing file.

Update hunk semantics:

- `@@` starts a hunk; `@@ some context` can provide an extra positioning anchor.
- A line starting with a space is a context line, and must take part in matching the old content.
- A line starting with `-` is an old line.
- A line starting with `+` is a new line.
- `*** End of File` can be used as an EOF anchor, matching preferably from the end of the file.

## Output contract

| Field | Type | Description |
| --- | --- | --- |
| `files` | array | The path, operation type, diff, and added/removed line counts of each affected file |
| `structuredPatch` | array | The diff hunks of all files for display |
| `summary` | string | Short summary, for example `M src/a.ts`, `A src/b.ts` |

The model-visible result returns only a short confirmation and a file summary; the complete diff goes into the structured output, the permission UI, events and the debug projection. The TUI diff preview shares with `Edit` the same structured hunk projection and Shiki token highlighting path, and degrades to a plain-text diff on failure.

## Behavior semantics

Core flow:

1. Parse the patch envelope and all file sections.
2. Normalize relative paths to absolute paths under the session cwd.
3. Do verification on all files first; do not write while verifying.
4. An Update hunk is matched in LF Unicode logical content; on write-back the original file encoding and lineEndings are kept, including legacy Chinese encodings such as GB2312 / GBK / GB18030.
5. The matching strategy is, in order, exact, trimEnd, trim, Unicode punctuation normalization. No cross-file search or open-ended semantic guessing is allowed.
6. When any hunk cannot be found, a path is illegal, a file state does not fit the operation type, or the parser fails, the whole patch fails and produces no file side effects.
7. After all verification succeeds, generate a diff per file and enter edit permission approval.
8. If any file's encoding is unsupported, it looks binary, or the patched content cannot be encoded back to the original encoding, the whole patch must fail and write no file.
8. After approval passes, apply writes and deletions per file.

## Permission model

`ApplyPatch` shares the `edit` permission with `Edit` / `Write`:

- `readOnly=false`
- `destructive=false`
- `concurrentSafe=false`
- `sideEffectScope=workspace`
- `riskLevel=medium`
- `needsApproval=true`

The permission pattern source is all affected paths in the patch.

## Validation and errors

A stable error code or structured context must be provided for:

- The patch lacks a begin/end marker.
- The patch is empty.
- A file section header is invalid.
- The update target does not exist.
- The delete target does not exist.
- The update hunk cannot find the expected lines.
- In a multi-file patch, verification fails for any file.

On failure, the other files that were verified successfully must not be written.

## Spark design conclusions

`ApplyPatch` solves the problem that `Edit.old_string` is easily affected by line numbers, tabs, newlines and copying of long strings. Through structured hunks, context lines and pre-verification it confines compatibility issues to a local diff. It is not a shell that replaces Python/sed replacement scripts, but a first-class tool managed uniformly by permissions, trace, adapters and the diff UI.
