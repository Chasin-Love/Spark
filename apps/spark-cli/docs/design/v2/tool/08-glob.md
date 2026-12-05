# Glob Tool

## Capabilities

`Glob` finds files by file name or path glob pattern. It only answers "which file paths match this pattern", does not read file contents, and does not take on content search.

`Glob` was originally designed as an Explore-only built-in tool. The current default is the
embedded search branch, where neither the main agent nor the `Explore` child runtime exposes direct `Glob`;
repository path search is taken over by the `find` function in Bash. When Windows CMD or the legacy shell fallback
cannot inject Bash functions, it goes back to the non-embedded/direct branch and exposes `Glob`.

Model prompts should clearly distinguish:

- Under the embedded branch, the main agent and Explore should use Bash `find` to find file names, extensions and directory structure.
- Under the direct fallback branch, the main agent and Explore can use `Glob` to find file names, extensions and directory structure.
- The main agent should not pretend that `Glob/Grep`, which are absent from the current provider-visible tool pool, are available.

The model-visible description uses short wording: in the direct fallback branch the `Glob` provider-visible
description is fixed as:

`Fast file pattern matching. Supports glob patterns like "**/*.js" or "src/**/*.ts". Returns matching file paths sorted by modification time.`

Spark currently does not switch the `Glob` description dynamically by model, and all models use the same short wording.

Open-ended multi-round search is not guided in the `Glob` description. Spark currently switches the provider-visible
search surface by branch: the embedded branch is taken over by Bash `find` / `grep`; only the direct fallback branch keeps the
`Glob`, `Grep`, `Read` combination for multi-round search.

## Input

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `pattern` | `string` | Yes | `The glob pattern to match files against` |
| `path` | `string` | No | `The directory to search in. If not specified, the current working directory will be used. IMPORTANT: Omit this field to use the default directory. DO NOT enter "undefined" or "null" - simply omit it for the default behavior. Must be a valid directory path if provided.` |

The provider-visible input schema adds no extra restrictions such as `minLength`; runtime path resolution is still handled by the tool layer and `FileSystemPort`.

## Output

| Field | Type | Description |
| --- | --- | --- |
| `durationMs` | `number` | Search duration. |
| `numFiles` | `number` | Number of files returned. |
| `filenames` | `string[]` | Matching file paths. Paths are relative to the session cwd where possible, to save tokens. |
| `truncated` | `boolean` | Whether it was truncated by the result limit. |

## Permissions and side effects

- `readOnly: true`
- `destructive: false`
- `sideEffectScope: "none"`
- `concurrentSafe: true`
- `needsApproval: false`
- Permission rules match `path` and `pattern`, with deny taking priority over ask.

`Glob` can access the file system only through `FileSystemPort.searchFiles`. The core handler must not call `fs`, `child_process` or a shell directly.

## Result budget

By default at most 100 paths are returned. When the result exceeds the model budget it must be truncated through `resultBudget` or go into artifact/storage.

## Failure paths

- `invalid_path`: `path` is empty, is not a directory, or is rejected by a later filesystem permission adapter.
- `invalid_pattern`: the glob pattern is empty or cannot be parsed.
- `permission_denied`: path permission was denied.
- `io_error`: underlying file system error.
- `cancelled`: the adapter should stop traversing when the call is cancelled.

## Trace

When the handler calls `FileSystemPort.searchFiles` it must propagate `traceId`, `spanId`, `parentSpanId`, `sessionId` and `turnId`.
