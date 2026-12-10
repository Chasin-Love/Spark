# Computer Use Producer Detection

## Rules

The real Computer Use implementation comes from the workspace package `@spark/cua` (the producer). The open-source export replaces it with the `packages/spark-cua`
placeholder package, which declares `zcodeCuaPlaceholder: true` in `package.json` and fails closed on all capabilities.

The placeholder keeps the public `build` and `tsconfig.json` entry points, and its build only checks the bundled type declarations.
The log callback's traceId and parameter types match the real producer, so shared callers need no per-release branching.
The `vitest.config.ts` referenced by the root unit tests must also exist, running the unavailable-contract tests for the placeholder execution entry and the broker.

Steps in development, build and packaging that serve only the real Computer Use must detect the real producer before running;
when it is not detected they are skipped, so the open-source tree's entries never fail over missing private artifacts:

| Step                                                                   | Location                                              |
| ---------------------------------------------------------------------- | ----------------------------------------------------- |
| Dev startup builds the macOS Helper and injects Helper env vars        | `scripts/dev-desktop-env.mjs`                         |
| Dev-mode staging of the Computer Use plugin's native deps (Sharp)      | `scripts/stage-dev-cua-plugin-runtime.mjs`            |
| Windows runtime asset prep `prepare:windows-cua-helper`                | `packages/desktop/scripts/prepare-runtime-assets.mjs` |
| Packaging bundles the macOS Helper and Windows Helper assets, and post-pack Helper verification and finalization | `packages/desktop/electron-builder.config.js`         |

Sharp staging and verification still follow "whether the producer declares the Sharp dependency" (`isSharpRequiredByComputerUse`),
consistent with this detection: the real producer declares Sharp, the placeholder does not.

## Owner and interface

- Single decision point: `readComputerUseProducer` / in `packages/desktop/scripts/computer-use-producer.mjs`
  `isRealComputerUseProducerInstalled`. It walks up from the desktop package directory to the most recently installed `@spark/cua`,
  and reads the manifest's `zcodeCuaPlaceholder` field.
- The build config evaluates synchronously; the decision does one small synchronous file read.

## Acceptance

1. Closed-source (real producer): the steps above behave unchanged.
2. Placeholder: `pnpm dev:desktop`'s prep scripts load, the dev-mode plugin runtime staging returns empty, Windows prepares no Helper,
   and packaging neither bundles nor verifies a Helper.
3. Unit tests: `packages/desktop/test/placeholderProducerDetection.test.ts` covers the real, placeholder and not-installed cases plus staging skip.
