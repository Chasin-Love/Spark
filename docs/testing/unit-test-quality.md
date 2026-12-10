# App Unit-Test Retirement Spec

## Decision and Scope

2026-10-26: the App full chain no longer maintains standalone business unit tests. Delete business test/spec files in desktop, UI, services, shared protocol,
Web, Provider, RPC, Client, Server, and Source Server,
including unregistered tests next to source and module contract.test.ts files. This retires by ownership, without claiming item by item that a test had no value.
Product runtime code and product behavior are unchanged.

Keep the Agent CLI (apps/spark-cli), CUA producer (packages/spark-cua), desktop E2E,
browser acceptance, Android device acceptance, and engineering tests for build, release, architecture, database schema, E2E tooling, etc.
Engineering tests are judged by what they test; a file is not deleted just because it lives in packages/desktop/test.
Engineering Vitest files are registered through an explicit list; the business unit-test glob of packages/\*/test must not be reintroduced.

## Execution Entry Points

- Remove the App's test, test:unit, test:unit:affected, and test:coverage commands; the engineering affected selector is limited to engineering projects.
- Keep the standalone test:engineering (Vitest engineering checks), test:architecture, db:schema:check,
  CLI/CUA's own test commands, and the existing E2E entries. The root Vitest config only registers engineering tests and CUA.
- The root `pnpm typecheck` includes `packages/desktop/tsconfig.renderer-services.json`, checking whether the Renderer's remote-service assembly satisfies the shared interfaces; an engineering regression verifies the file is actually covered by the root command and its project references. This narrow project does not claim to cover the full Renderer, which is still checked separately by `tsconfig.renderer.json`.
- pre-push keeps a clean worktree, resolves non-deleted targets to HEAD commits, and runs Lint, schema, architecture checks, and affected engineering tests; it does not select or run App unit tests.
- Exception: targeted sampling guarding privacy or security boundaries may run automatically as path-triggered MR CI jobs (neither in pre-push nor in the engineering Vitest list),
  such as `test:auto-update-source-security` and `test:project-token-retry-after`.
  `test:agent-crash-diagnostic` (`.gitlab/ci/23-agent-crash-diagnostic.yml`) runs
  `packages/desktop/test/agent-crash-diagnostic.node.test.ts`: Agent exit diagnostics and stderr credential masking before reporting to ARMS;
  0xE0000008 cannot be produced by a real process on Linux, so only pure functions are sampled.
  Architecture and engineering tests keep receiving push ref info and use real Git baselines; annotated tags are peeled to commits first.
  Engineering selection follows the official Vitest dependency graph, selecting only engineering projects; when nothing is related or a full selection happens, it explicitly reports not run,
  full selection is still skipped per the existing rules and not claimed as passing; explicit full runs use test:engineering.
- Remove the lint-staged wiring, coverage config, and disabled CI unit-test jobs only used by App unit tests.
  Vitest and its patches stay if still used by engineering, CLI, or CUA.

## Architecture and Development Rules

The required files of a managed module become module.ts, contract.ts, contract.example.ts, and CONTRACT.md.
Architecture checks keep validating module dependencies, layering, public entries, cycles, and source size; contract.test.ts is no longer required or auto-generated.
Generators must not delete existing tests; CLI/CUA's independent test rules stay in effect.

App behavior changes update the spec first, then verify with existing E2E, browser acceptance, or repeatable runtime scenarios; interaction changes must still maintain E2E.
No new E2E is created per deleted unit test, and original unit-test coverage is not automatically marked as E2E-covered.
When an engineering tool has a behavior change, update its engineering regression test first, then the implementation.

## Shared Resources and Coverage Evidence

Before deleting test-only helpers, mocks, snapshots, dependencies, and configs, check for remaining consumers.
The shared/test/fixtures/fake-relay-v2, UI browser, and workflow fixtures used by E2E are kept;
CLI/CUA references, build resources, and package exports are protected the same way.

The coverage matrix and feature map only declare currently valid verification evidence. App unit-test paths in old specs,
historical run records, and the unit-test-review ledger are pre-retirement evidence and do not mean the coverage still exists; historical case counts and pass records are not rewritten.
The machine-read current automation indexes, exact-path whitelists, roadmap, and derived statistics must remove retired evidence in sync;
scenarios whose only evidence was retired are explicitly recorded as missing / ready-to-write, no longer declared partial / implemented.
Kept CLI/CUA evidence is attributed by full path, and must not be marked retired because a same-named App file was deleted.
Retired evidence in the current coverage matrix is marked in place with `retired:<original path>` per entry, not just a top note;
status lines whose only evidence is retired change to unit-retired / missing, while mixed evidence keeps its actual remaining coverage.
The coverage audit scans all coverage matrix bodies, aliases of any length, and status lines, without limiting retirement checks by main path ID length.

## Acceptance

1. Record the starting point, fix the business deletion list and engineering keep list; check that CLI/CUA/E2E and product runtime files are not deleted or rewritten.
2. First verify the architecture checker no longer requires contract.test.ts, the generator no longer generates it, and modules missing other contract files are still rejected.
3. Validate the imports, file resources, configs, and commands of kept tests; remove dead execution entries and test-only dependencies.
4. Run typecheck, lint, architecture:check --changed, changed-format checks, schema checks, and affected engineering tests.
   Verify the Vitest registration list contains no App business tests and E2E fixtures still type-check; run the corresponding E2E when E2E wiring was modified.
5. When kept tests were not run or the environment was limited, say so honestly; "no tests to select" does not count as passing. Commit locally after the required checks pass.

Historical per-file quality-review rules and cleanup records can be read from this file's Git history; the old rules are no longer used to demand App unit tests back.
