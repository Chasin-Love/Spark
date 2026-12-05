# Bootstrap commands

`pnpm bootstrap` is the default local initialization entry. It first pulls the `apps/spark-cli` submodule, then installs dependencies, prepares the desktop local runtime resources, and runs the bootstrap build; by default it does not prepare the remote `mock-cdn` resources.

`pnpm bootstrap:with-remote` keeps the full initialization flow needed for remote debugging. It first pulls the `apps/spark-cli` submodule, then installs dependencies, prepares the desktop local runtime resources and runs the bootstrap build, and finally uses `@spark/server-cli stage:remote-assets` to generate `source-server-release.json` and the four platform archives. It no longer generates the legacy manifest/components.

To prepare only the Source Server resources on their own, run `pnpm prepare:remote-assets`.

Linux SSH development verification uses `pnpm prepare:remote-assets:linux`, which builds only `linux-x64` and
`linux-arm64`, and does not run submodule initialization, dependency installation, or the bootstrap build of other workspaces.
This command reuses Source Server staging: the Server CLI/Core is built once, the first target builds the Agent and the required
plugin runtime, and the second target reuses the same-round Agent; each target still carries the complete Node, tools, dependencies and plugin resources.
The prerequisite is that workspace dependencies are already installed. It does not start Desktop, and it does not automatically connect to or update the remote side.

The Linux-only entry generates only the two complete archives needed for SSH full-package installation, not separate component archives.
Staging still computes each component's `paths`, `sha256` and `sizeBytes` and writes them into the in-package manifest, only omitting
the component `archivePath`, skipping the component second hash, temporary copy and compression. The original all-platform entry keeps generating component archives.
When staging again, the target's old component archives are cleaned up so historical files are not mistaken for this round's output; full resource assembly,
plugin runtime and license notice validation, whole-package SHA/size and the descriptor publish rules all keep their original behavior.

When `SPARK_ENV` is unset or blank, the new command defaults to `production`, consistent with `pnpm dev:desktop`;
explicit values are trimmed and lowercased, only `test` / `production` are accepted, and illegal values fail before the build and artifact changes.
The test environment uses `SPARK_ENV=test pnpm prepare:remote-assets:linux`, then starts
`pnpm dev:desktop:test`. The original `prepare:remote-assets` and `bootstrap:with-remote` still build all four platforms.

```text
old descriptor revoked → build Server CLI/Core → Linux x64 (build Agent)
                     → Linux arm64 (reuse Agent) → publish the Linux dual-arch descriptor
each target: resource assembly and validation → one component hash → manifest → whole-package compression (no separate component archives)
```

The two archives are written to `packages/desktop/mock-cdn/releases/<version>/` of the current version;
`source-server-release.json` contains only this round's two Linux targets with their SHA/size, and does not merge old macOS entries.
If any target fails, no new descriptor is published; existing macOS archive files are not deleted on its own initiative, but they are no longer
referenced by that descriptor. To restore macOS verification, run the all-platform entry again. Build commands must not write to the same workspace's release directory concurrently.
Regression tests cover the real CLI's target selection, Agent reuse parameters, environment passing, failure abort, and the dual-arch
archive/descriptor publishing and old-entry retirement; these tests are not replaced by a full remote build or SSH on-device verification.
The component-archive optimization must also cover: the Linux entry passing the skip parameters, the all-platform entry keeping its original behavior, the complete package being installable,
component hashes matching the default packaging, old component archives being cleaned up, and still failing when required resources are missing.

When `bootstrap:with-remote` prepares the desktop official plugin runtime, it must first clean that plugin's old
`dist`; when the plugin root has a `tsconfig.json`, TypeScript compilation runs first, then runtime packaging and artifact validation.
The documentation plugin's source lives in the shared `office-runtime`; with no tsconfig of its own, the declared build script runs directly. The filesystem API used for cleaning
must be imported explicitly; when cleaning or building fails, the error keeps propagating to the entry, and old artifacts must not be reused. Regression acceptance runs
the real cleaning function, covering plugins with and without tsconfig, and with an old `dist` present or absent, confirming that cleaning happens before the build command.

## Product environment for remote initialization

`bootstrap:with-remote` selects the product environment uniformly at the entry: when `SPARK_ENV` is unset or blank, it defaults to
`production`, consistent with the `pnpm dev:desktop` that runs afterward; an explicit `test` / `production` is trimmed,
lowercased, and passed to all build subprocesses. Illegal values must error before dependency installation, cleaning or building.
The local runtime, Source Server Core and remote Agent must use the same selection; a sub-build must not fall back to the
test environment on its own.

```text
before the fix: bootstrap:with-remote -> no environment specified -> remote package test
                dev:desktop           -> production -> production credentials sent to the test model address -> 401
after the fix:  bootstrap:with-remote -> entry selects production -> local and remote artifacts on the same environment
                dev:desktop           -> production -> production credentials match the model address
```

For test-environment joint debugging, first run `bootstrap:with-remote` with `SPARK_ENV=test`, then run
`pnpm dev:desktop:test`. After the test environment is explicitly selected, plain `dev:desktop` still means production
and does not automatically rebuild or convert the remote installation package. An existing test-environment archive must be rebuilt and the remote side updated to switch to production.

Plain `bootstrap`, the standalone `prepare:remote-assets` and the generic builder keep their original environment selection rules;
this entry constraint does not change Provider Provisioning's built-in configuration authority, the runtime protocol or task recovery semantics.
Regression acceptance covers default/blank values, both explicit environments, early failure on illegal values, and plain bootstrap's original behavior;
it intercepts the build subcommands and verifies that the environment passed by the real entry matches the actually selected Built-in Provider model address.

## Build boundary of the Agent shared migration module

The CLI, Desktop agent and SEA reuse the alias configuration of
`apps/spark-cli/packages/cli/scripts/build.mjs`. `@spark/shared/sqlite-migrations` must resolve exactly to
`packages/shared/src/node/sqliteMigrations.ts` and be bundled into the Agent bundle; otherwise the generic
`@spark/shared` alias appends the subpath after `src/index.ts`, causing the bootstrap packaging to fail.
The build regression test uses the real session migration entry and esbuild to verify that the shared implementation is inlined and no
external dependency on that subpath remains. This fix only adjusts build resolution; it does not change the migration SQL, checksum, ledger or execution order.
