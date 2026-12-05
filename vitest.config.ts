import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

import engineeringTestFiles from "./scripts/engineering-test-files.json";

export default defineConfig({
  // Tests pin the event-reporting endpoint, so the telemetry reporting chain is verifiable in unit tests; real builds are decided by scripts/build-time-config.mjs.
  define: {
    __ZCODE_TELEMETRY_REPORT_ENDPOINT__: JSON.stringify("https://zcode.z.ai/api/v1/event/report"),
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "packages/ui/src"),
      "@desktop": resolve(__dirname, "packages/desktop/src"),
      "@web": resolve(__dirname, "packages/web/src"),
      // Unit tests that indirectly import desktopNetworkTelemetry etc. do not need a real ARMS; cases that need vi.fn override it with vi.mock inside the file
      // Bugfix: the specific /browser subpath must be ordered before the package-root alias, otherwise the root alias would splice it into a nonexistent stub.ts/browser.
      "@arms/rum-electron/browser": resolve(
        __dirname,
        "packages/desktop/test/mocks/armsRumElectronStub.ts",
      ),
      "@arms/rum-electron": resolve(
        __dirname,
        "packages/desktop/test/mocks/armsRumElectronStub.ts",
      ),
    },
  },
  test: {
    setupFiles: ["./vitest.setup.ts"],
    // The official dependency graph does not track setupFiles; a shared config change must explicitly select the whole project suite and report the skips.
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      "**/{vitest,vite}.config.*",
      "**/vitest.setup.ts",
      // The managed worktree path contains .codex, and globstar does not match hidden directories by default; key entries use exact absolute paths.
      ...[
        "package.json",
        "vitest.config.ts",
        "vitest.setup.ts",
        "scripts/engineering-test-files.json",
      ].map((file) => resolve(__dirname, file)),
    ],
    // Fix reason: the full run's stdout also forwards console output from **passing** tests - cases in the services layer
    // that use createServiceLogger print thousands of lines of multi-line logs even when green, so the full output bloats to
    // ~3.3MB, exceeding the 256KB per-command stdout cap of the CI/workflow gate, so the gate judged the whole command
    // "cannot execute" rather than a test failure. passed-only hides only the console of passing tests; logs and
    // assertion diffs of failing cases are kept intact (diagnostic ability is not degraded); when all green the output shrinks to ~140KB.
    silent: "passed-only",
    // Fix reason: when the full unit run concurrently runs Git, zip and Electron module imports, the default 5s timeout on low-spec or heavily loaded machines
    // is easily broken through early (spawning git subprocesses and slower module imports -> flaky timeouts); file-handle cleanup after an interrupt on
    // Windows also triggers EPERM/ENOTEMPTY. Previously only Windows was relaxed, but low-spec macOS/Linux machines are likewise slowed in spawn by
    // memory jitter (swap thrashing), so concurrency is lowered uniformly and the timeout widened.
    hookTimeout: 30_000,
    maxWorkers: 4,
    testTimeout: 30_000,
    // Project tests use an explicit list; App business unit tests are no longer discovered. Real subprocess tests run serially.
    projects: [
      {
        extends: true,
        // Regression tests of the evaluation tools run these scripts as subprocesses; once declared as resources, tests can import them (getting only the path),
        // and with them in the dependency graph, changing a script selects the affected project tests under docker/plugin-eval/legal-bench/test/.
        assetsInclude: ["**/docker/plugin-eval/**/*.{pl,sh,py}"],
        test: {
          name: "engineering",
          include: engineeringTestFiles,
          pool: "forks",
          fileParallelism: false,
          maxWorkers: 1,
        },
      },
      "packages/spark-cua/vitest.config.ts",
    ],
  },
});
