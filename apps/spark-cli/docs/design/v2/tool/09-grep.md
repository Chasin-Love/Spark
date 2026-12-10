# Grep Tool

Implementation status (2026-05-08): L1 has landed. The core handler starts content search only through
`FileSystemPort.searchText` and propagates `traceId` / the abort signal; the Node
adapter uses the bundled ripgrep WASM by default, and degrades to a JS fallback when WASM is unavailable.
The failure paths now include a stable `cancelled` FileSystemPort error code and the
`grep_cancelled` tool contract code, and the handler maps a search cancellation to `tool_cancelled`, to avoid
misreporting a user cancellation as an ordinary I/O failure.

## Capabilities

`Grep` searches file contents. Semantically it is equivalent to a controlled ripgrep capability: regex matching, limiting files by glob/type, and returning a file list, matching lines or counts by output mode.

The model-visible description and input schema description use the short wording of the direct fallback branch;
the embedded branch does not expose the direct `Grep` tool. The input schema adds no extra restrictions such as `minLength`, `minimum`,
`integer`.

Spark currently does not switch the `Grep` description dynamically by model, and all models use the same short wording.

`Grep` was originally designed as an Explore-only built-in tool. The current default is the
embedded search branch, where neither the main agent nor the `Explore` child runtime exposes direct `Grep`;
repository content search is taken over by the `grep` function in Bash. When Windows CMD or the legacy shell fallback
cannot inject Bash functions, it goes back to the non-embedded/direct branch and exposes `Grep`.

Model prompts should make clear:

- Under the embedded branch, the main agent and Explore should use Bash `grep` for content search.
- Under the direct fallback branch, the main agent and Explore can use `Grep` for content search.
- The main agent should not pretend that `Glob/Grep`, which are absent from the current provider-visible tool pool, are available.

## Input

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `pattern` | `string` | Yes | `The regular expression pattern to search for in file contents` |
| `path` | `string` | No | `File or directory to search in (rg PATH). Defaults to current working directory.` |
| `glob` | `string` | No | `Glob pattern to filter files (e.g. "*.js", "*.{ts,tsx}") - maps to rg --glob` |
| `output_mode` | `"content" \| "files_with_matches" \| "count"` | No | `Output mode: "content" shows matching lines (supports -A/-B/-C context, -n line numbers, head_limit), "files_with_matches" shows file paths (supports head_limit), "count" shows match counts (supports head_limit). Defaults to "files_with_matches".` |
| `-B` | `number` | No | `Number of lines to show before each match (rg -B). Requires output_mode: "content", ignored otherwise.` |
| `-A` | `number` | No | `Number of lines to show after each match (rg -A). Requires output_mode: "content", ignored otherwise.` |
| `-C` | `number` | No | `Alias for context.` |
| `context` | `number` | No | `Number of lines to show before and after each match (rg -C). Requires output_mode: "content", ignored otherwise.` |
| `-n` | `boolean` | No | `Show line numbers in output (rg -n). Requires output_mode: "content", ignored otherwise. Defaults to true.` |
| `-i` | `boolean` | No | `Case insensitive search (rg -i)` |
| `-o` | `boolean` | No | `Print only the matched (non-empty) parts of each matching line, one match per output line (rg -o / --only-matching). Requires output_mode: "content", ignored otherwise. Defaults to false.` |
| `type` | `string` | No | `File type to search (rg --type). Common types: js, py, rust, go, java, etc. More efficient than include for standard file types.` |
| `head_limit` | `number` | No | `Limit output to first N lines/entries, equivalent to "| head -N". Works across all output modes: content (limits output lines), files_with_matches (limits file paths), count (limits count entries). Defaults to 250 when unspecified. Pass 0 for unlimited (use sparingly — large result sets waste context).` |
| `offset` | `number` | No | `Skip first N lines/entries before applying head_limit, equivalent to "| tail -n +N | head -N". Works across all output modes. Defaults to 0.` |
| `multiline` | `boolean` | No | `Enable multiline mode where . matches newlines and patterns can span lines (rg -U --multiline-dotall). Default: false.` |

`-o` takes effect only with `output_mode: "content"`; the `files_with_matches` and `count` modes must ignore
`onlyMatching`. When a `multiline: true` match spans lines, the adapter must, following `rg -n -o`
semantics, expand the matched text into several non-empty line entries and increment `lineNumber`, and must not keep embedded newlines in
a single provider-visible entry. If `-A` / `-B` / `-C` / `context` are also requested, the context lines should still be
returned as full line entries with `matched: false`. The provider-visible runtime follows the `--json`
parse path: LF/CRLF are line terminators, a trailing newline produces no extra empty line, and a lone `\r` is kept as matched text;
a zero-length regex match still keeps an empty-string entry, as in native ripgrep results.

## Output

| Field | Type | Description |
| --- | --- | --- |
| `mode` | `"content" \| "files_with_matches" \| "count"` | The actual output mode. |
| `durationMs` | `number` | Search duration. |
| `numFiles` | `number` | Number of files returned. |
| `filenames` | `string[]` | File list in `files_with_matches` mode. |
| `content` | `string` | Text result in `content` or `count` mode. |
| `numLines` | `number` | Number of lines returned in content mode. |
| `numMatches` | `number` | Number of matches found. |
| `truncated` | `boolean` | Whether it was truncated by `head_limit` or the result budget. |
| `appliedLimit` | `number` | The count limit actually triggered. Omitted when not truncated. |
| `appliedOffset` | `number` | The offset actually applied. Omitted when not set. |

## Permissions and side effects

- `readOnly: true`
- `destructive: false`
- `sideEffectScope: "none"`
- `concurrentSafe: true`
- `needsApproval: false`

`Grep` can access the file system only through `FileSystemPort.searchText`. Core must not call `fs`, `child_process` or a shell directly.

The Node adapter runs content search by default with the ripgrep WASM capability shipped with the package. WASM ripgrep is an infrastructure-layer detail: it is not exposed to core, does not require the user's system to have `rg` installed, and does not run external commands through a shell. The adapter must keep a controlled JS fallback, for WASM initialization failure, a packaging environment that does not support WASI, or test injection; the fallback's behavior should stay as consistent as possible with the ripgrep output contract.

The first version adds no `FORGE_` environment variable switch. Both the ordinary npm package and the SEA package must include the ripgrep WASM runtime code in the release artifact, see `docs/design/v2/tool/11-ripgrep-wasm-packaging.md`.

## Result budget

The default `head_limit` is 250, to keep broad searches from polluting the context. `head_limit: 0` is an explicit request for unlimited output, but the executor must still apply `resultBudget`, and write to artifact/storage when necessary.

## Failure paths

- `invalid_path`: `path` is not a file/directory, does not exist, or is rejected by a later filesystem permission adapter.
- `invalid_pattern`: ripgrep reports a regex parse failure, or the JS fallback cannot compile the regex.
- `permission_denied`: path permission was denied.
- `too_large`: a single file, the total result or the WASM output exceeds the adapter's capability limit and cannot be degraded.
- `io_error`: underlying file system error.
- `cancelled`: when a call is cancelled the adapter should check the cancellation state before entering the search and after the search returns; the JS fallback must also keep checking the cancellation state during traversal and reading.

## Trace

When the handler calls `FileSystemPort.searchText` it must propagate the unified execution context. The adapter I/O, truncation state, errors and result budget serialization of the search should all belong to the same `traceId`.
