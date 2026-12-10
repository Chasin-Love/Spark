# Ripgrep WASM Packaging

## Background

`Grep` is one of the most commonly used exploration tools in NL->Code. The earlier Node adapter implemented content search with TypeScript file traversal and regex matching, which met the basic contract, but in large repositories its performance, glob/type semantics and multiline/context behavior easily deviated from the mature ripgrep.

Starting from v2, the Node adapter of `FileSystemPort.searchText` uses by default the ripgrep WASM shipped with the npm package. This way the ordinary Node CLI, the SEA single-file package and cross-platform releases do not depend on the native `rg` command being preinstalled on the user's machine.

## Goals

- `Grep` goes through the bundled ripgrep WASM by default, with semantics aligned to ripgrep.
- Core still depends only on `FileSystemPort.searchText`, and does not know ripgrep exists.
- No new `FORGE_` environment variable is added; the search capability is decided by the adapter and the release artifact.
- Both the ordinary npm package release and the SEA packaging include the ripgrep WASM runtime code.
- When WASM is unavailable a JS fallback is kept, so that the tool can degrade.

## Non-goals

- Do not call the `rg` in the user's system through a shell.
- Do not require the user to install the native Rust ripgrep command.
- Do not introduce `fs`, `child_process` or WASI details into core/tool handlers.
- Do not pour large search results directly into the model context; they are still bound by `head_limit` and the result budget.

## Dependencies and boundaries

The Node adapter depends on `ripgrep@0.3.1`. This package exports the WASM ripgrep API in ESM form, the WASM bytecode is embedded with the package, and it does not depend on a platform native binary.

Dependency boundaries:

- `@spark/adapters` is responsible for importing and calling WASM ripgrep.
- `@spark/contracts` only defines the `FileSystemPort.searchText` input/output and error contract.
- `@spark/core` only calls the port, and does not depend on ripgrep arguments, WASI, package paths or packaging details.

## Search parameter mapping

| `FileSystemSearchTextRequest` | ripgrep WASM arguments |
| --- | --- |
| `pattern` | `-e <pattern>`, so that a pattern starting with `-` is not parsed as a flag. |
| `path` | The search target under the WASI preopen root. |
| `glob` | `--glob <glob>`。 |
| `type` | The adapter converts it into a ripgrep `--glob` extension filter, and validates again by `matchesFileType` after parsing the result, so that differences in ripgrep's built-in type aliases do not affect the contract. |
| `ignoreCase` | `-i`。 |
| `multiline` | `--multiline --multiline-dotall`。 |
| `outputMode: "content"` | `--json`, parsing match/context events. |
| `outputMode: "files_with_matches"` | `--count`, then derive the file list and match count from the non-zero counts. |
| `outputMode: "count"` | `--count`。 |
| `beforeContext` / `afterContext` / `context` | `-B` / `-A` / `-C`。 |
| VCS directories | The adapter appends globs that exclude `.git`, `.svn`, `.hg`, `.bzr`, `.jj`, `.sl`. |

`headLimit` and `offset` are still applied on the adapter side, so that the truncation semantics of the three output modes are consistent.

## Packaging

The ordinary packaging path must let the bundler resolve `ripgrep` and its internal WASM ESM module. Build verification should cover the `packages/cli` bundle.

The SEA packaging path must keep building the single-file package starting from the standard Node CLI artifact. Because ripgrep WASM is already embedded as a JavaScript module, SEA does not need to copy a platform native binary additionally; if the dependency is later changed to an external `.wasm` file, this spec must first be updated to make asset copying, runtime location and cross-platform tests explicit.

## Error behavior

- ripgrep exit code `1` means no match, returns an empty result, and is not treated as an error.
- A ripgrep regex parse error is mapped to `invalid_pattern`.
- A ripgrep path, permission or WASI I/O error is mapped to `not_found`, `permission_denied` or `io_error`.
- When WASM initialization, loading or the runtime is not supported, the adapter may degrade to the JS fallback; after a failed degradation the error is classified by the original error.
- The cancellation signal is checked at least before and after the search; the JS fallback must also check it between traversal and file reads.

## Test coverage

- The adapter unit tests cover `content`, `files_with_matches` and `count`.
- Cover a pattern starting with `-`, proving the implementation uses `-e`.
- Cover `glob`, `type`, `ignoreCase`, `context` and `multiline`.
- Cover the mapping of a ripgrep invalid regex to `invalid_pattern`.
- Cover that the ordinary CLI bundle builds; the SEA script tests keep verifying the build arguments and asset behavior.
