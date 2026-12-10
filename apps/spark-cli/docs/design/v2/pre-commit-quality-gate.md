# Pre-commit Quality Gate

## Document positioning

This doc defines the repo-level Git pre-commit quality gate, with maturity `L1 Local Workflow Contract`. It serves as a quick defense before a development commit, and does not change the runtime agent loop, tool runtime, permission system or release path.

## Goals

- Automatically run the root `pnpm lint` before a local commit.
- Automatically run the root `pnpm test` after lint passes.
- Reuse the existing npm scripts, and do not copy lint or test rules into the Git hook.
- Use Husky to manage Git hooks, keeping the install experience of a standard Node.js CLI repo.
- Add no `FORGE_` environment variable, read no external config, and touch no database structure.

## Non-goals

- Does not replace CI. CI should still independently run lint, test, typecheck and release-related verification.
- Does not run build, coverage or end-to-end tests in pre-commit, to avoid making the ordinary commit path too heavy.
- Does not bypass explicit user Git operations; maintainers can still use native Git commands to skip the hook temporarily.

## Execution contract

The pre-commit hook lives at `.husky/pre-commit`, and the execution order is fixed as:

1. `pnpm lint`
2. `pnpm test`

When any command returns a non-zero exit code, the commit fails, and the corresponding command outputs the error details. The hook does not swallow errors, rewrite exit codes or generate extra files.

## Installation contract

The root `package.json` uses the `prepare` script to run `husky`, ensuring the Git hook shims are initialized after dependencies are installed. Husky is installed as a root devDependency, to avoid each workspace package declaring it repeatedly.

## Cross-platform constraints

- The hook script calls only `pnpm` and existing npm scripts, and uses no POSIX-specific pipes, redirects, path joining or shell string composition.
- Git for Windows runs the Husky hook through its bundled shell; the script content is kept minimal, to reduce Windows shell differences.
- The actual lint/test logic is still handled cross-platform by the repo scripts and Turbo.

## Error behavior

- `pnpm lint` fails: stop, do not run test, and the commit fails.
- `pnpm test` fails: the commit fails.
- Husky not installed or Git hooks not initialized: `prepare` is responsible for repairing it at dependency install; if the user disables Git hooks, that is local Git config behavior and is not covered in code.

## Test coverage

- `npm run lint`
- `npm test`
- Manually verify that `.husky/pre-commit` is executable and calls `pnpm lint` and `pnpm test` in order.
