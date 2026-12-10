# Todo146: Package built-in Provider config per product environment

Status: implemented; this round's build verification and re-review complete.

> Later ruling: Todo147 changed to using the production file as the sole editing source, with scripts deriving test-account URLs and site rules.
> The "two files initially identical" note below only records the state when this Todo completed; independent maintenance is no longer required.

## Decided scope

- The formal config keeps `config/provider/zcode-builtin.json` and adds `zcode-builtin.test.json`.
  Initial content and revision are exactly identical; independent maintenance is allowed afterwards.
- Selection happens via the build-time `SPARK_ENV`; product environment is not inferred from branch or `NODE_ENV=production`.
- Desktop, CLI, SEA, HTTP Server, remote Server, and Server CLI share the build selection and validation entry.
- Output asset paths and the runtime Schema are unchanged; no new Overlay, no personal-config migration, no online config publishing.
- Config must update even when reusing old CLI JS; the Turbo cache records environment and config inputs.
  The remote tar keeps reusing the existing content hash, with no duplicate cache construction.

Detailed contract: [双环境打包](../../../builtin-provider-config-build-environments.md) (dual-environment packaging).

## Acceptance

- [x] Different environments, and content changes within the same environment, both reach the final config asset / embedded artifact.
- [x] Missing, corrupted JSON, or Schema errors fail the build directly; the other config is never silently used.
- [x] Reused JS, SEA assets, and Desktop and Server entries covered; dev-mode and packaged-mode paths are correct.
- [x] The two real configs are initially exactly identical and both fully decode.
- [x] Types, lint, affected tests, build, and the overall re-review are complete; uncovered real-machine packaging limits are recorded.

## 2026-09-14 verification and re-review

- 13 new build contract cases passed: temp Release with different content, environment selection, missing and corrupted,
  same-environment update, refresh after JS reuse, real CLI build, SEA assets, and the tsup config's own execution after bundling.
  The Node contract joins daily regression via a Vitest wrapper case.
- 11 related Vitest files, 103 cases passed (including the Node contract entry above); type, format, and architecture checks passed,
  lint 0 errors, 42 pre-existing warnings.
- Existing CLI build / SEA tests: 50 passed, 1 pre-existing failure: the SEA/TUI extraction closure lacks
  `@spark/shared/src/index.ts`. The same error reproduces on a clean `hotfix/3.12.2` baseline; this fix is not expanded.
- Real builds passed: CLI desktop-agent, Desktop main/host/preload/scheduler, HTTP Server, remote Server, Server CLI.
  The CLI's final sidecar JSON is byte-identical to the selected source file.
  The three Servers' final JS were parsed, confirming the embedded string matches the selected JSON exactly.
- A Turbo dry-run confirmed both configs and the shared tooling enter inputs, with test/production producing different hashes.
  The cache declaration only widens the CLI's two packaging tasks, so ordinary dependency packages do not all recompile over a JSON change.
- Real runs found tsup inlines config dependencies and relocates `import.meta.dirname`: switched to dynamically loading the shared build tooling,
  and added a real config-loader regression that does not rely on read-only path inference.
- Both configs are revision 26, and both byte-level SHA-256 hashes are
  `9aae91bac60f689edf8265806aba2317f1eac12b5793f32be14bdac462651e2d`。
- Re-review confirmed: no change to runtime environment injection, online-update priority, user data, or the continuous/replayable message chain.
  Full signed macOS/Windows installers, a full SEA executable, and real-machine install acceptance were not run;
  no UI interaction changed and no desktop interaction E2E was added. Not pushed; no remote config published.
