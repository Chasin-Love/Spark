# Count Lint Script

`pnpm lint:count` is a development-time code size observation script, used to count the length of `.ts` and `.tsx` files in the repo. It does not change lint rules and does not write workspace files; it only gives maintainers input for later splitting large files or setting lint thresholds.

## Goals

- Recursively count non-test `.ts` and `.tsx` files from the repo root.
- Output the line count, byte count and relative path of each file.
- Sort by line count from large to small by default, to find the largest files first.
- No new environment variable; it runs through the `lint:count` script of the root `package.json`.
- Implemented with the Node.js standard library, avoiding dependence on a POSIX shell, `wc`, `find` or platform-specific commands.

## Scan Contract

The script scans from the current working directory by default. To keep generated output and dependencies from polluting the statistics, it skips during recursion:

- `.git`
- `.next`
- `.turbo`
- `build`
- `coverage`
- `dist`
- `node_modules`
- `out`

To keep development debug packages from disturbing the observation of production code size, it skips during recursion:

- `packages/debug`

Test files are not counted, so that the size of fixtures, fake adapters and integration scenarios does not disturb the priority of splitting production code. The script skips:

- Files with any path segment equal to `tests` or `__tests__`
- Files whose names end with `.test.ts`, `.test.tsx`, `.spec.ts` or `.spec.tsx`

The script does not follow symbolic links, to avoid cross-platform symlink permission differences and looping directories. Paths are uniformly shown in the output as `/`-separated repo-relative paths.

## Output Contract

The output contains:

- Title: `TypeScript file lengths (.ts, .tsx)`
- Total number of files
- Total number of lines
- Total number of bytes
- Table columns: `Lines`, `Bytes`, `File`

An empty file counts as `0` lines; a file with only one newline counts as `1` line; an ordinary file with a trailing newline does not count an extra line.

## Error Behavior

File system errors bubble up to the script entry, and the CLI boundary outputs `lint:count failed: <message>`, with exit code `1`. The script does not swallow the underlying error and does not turn the error into an ordinary statistics row.

## Test Coverage

- Line counting covers an empty file, no trailing newline, CRLF and a trailing newline.
- File discovery covers `.ts`, `.tsx`, skipping test files, non-TypeScript files, skipping generated directories, and skipping `packages/debug`.
- Formatting covers the total count, total lines and sorting by line count descending.
