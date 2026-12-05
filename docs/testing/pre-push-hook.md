# Pre-push Hook

Husky's `.husky/pre-push` uses the Node / pnpm on the current PATH and runs `pnpm verify:pre-push`.
It does not hard-require mise, and never auto-installs tools, stashes the worktree or skips failed checks.

```text
Git push ref input → clean Git local env → worktree and target checks
                                      → remote target manifest consistency → lint → stale doc phrasing → schema → architecture tool tests → changed architecture check → affected engineering tests
```

- Staged, unstaged or untracked modifications all block the push; files Git ignores are ignored.
- The hook resolves each non-deletion target to a commit first, then compares it with the current HEAD; an annotated tag may point at HEAD; deleting a ref passes the target check; multiple refs are checked one by one.
- The hook keeps passing refs and SHAs through SPARK_PRE_PUSH_STDIN, and the architecture check and engineering tests use the real push baseline.
- Architecture baseline precedence: explicit argument or environment variable, CI variable, push remote SHA, upstream merge-base,
  default-branch merge-base, HEAD. A first push prefers origin/staging. See scripts/architecture/git-base.mjs for the implementation.
- An invalid explicit architecture baseline still fails. The engineering tests keep the baseline semantics of remote SHA / first-push staging merge-base / manual upstream; an invalid baseline must never be silently skipped.
- The Git local env must be cleaned first, so the engineering tests' temporary Git repos never mis-operate on the current repo.
- Stale doc phrasing check (`pnpm docs:stale-phrases:check`, `scripts/check-stale-doc-phrases.mjs`): after a rule changes, the old phrasing often lingers in other docs that restate it. The script registers retired phrasings, scans the Markdown under `docs/` and `apps/spark-cli/docs/`, fails on any hit and points to the current rule; `docs/plans/` and `docs/v4-refactor/` are historical records and are not checked. When changing a rule, add the old phrasing to the registry.
- The remote target manifest consistency check (`pnpm check:e2e-remote-targets`) directly compares the internal queue declaration with the public JSON, not depending on the affected import graph. It skips only when the private harness directory does not exist; with a queue present, a missing, broken or drifted manifest blocks the push, and the check rewrites no files.
- Any failed check blocks the push; the worktree check can also run standalone via node scripts/check-push-worktree.mjs.

## Test boundaries

The App unit tests have been retired per the [test spec](unit-test-quality.md); the root test, test:unit,
test:unit:affected, test:coverage and lint-staged test entries are no longer provided.

- Engineering Vitest: pnpm test:engineering <file>; the exact list is in scripts/engineering-test-files.json.
- Engineering incremental: pnpm test:engineering:affected --base <task start>; --dry-run previews the selection from the official dependency graph.
  pre-push uses --scope push; only engineering projects are selected, CLI/CUA still go through their own entries.
  A full selection reports skips per the existing rules, never counting a skip as a pass; an explicit full run uses pnpm test:engineering.
- Engineering execution tools regression: pnpm test:engineering-tools.
- Architecture and push tools: pnpm test:architecture; schema: pnpm db:schema:check.
- Node engineering tests: run node --test over the affected files.
- CUA: pnpm --filter @spark/cua test; the Agent CLI follows apps/spark-cli/AGENTS.md.
- Desktop and browser acceptance keep their existing entries and lifecycle, not replaced by the engineering checks.

Engineering Vitest runs real IO tests serially in independent processes, so concurrent Git, builds and native modules never interfere with each other.
Not executed, zero collected, platform-skipped or environment failure never count as passed. Day to day, only the affected engineering tests run, not the full set by default.
