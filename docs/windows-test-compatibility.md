# Windows unit test compatibility spec

## Background

On Windows development machines `pnpm test` once failed on a large scale (56 files / 161 cases) and intermittently crashed out with
`0xC0000005` (ACCESS_VIOLATION). After classifying case by case, about 97% were Windows environment compatibility
problems, in 8 root-cause categories; this spec records the fix for each root cause and the rules tests must follow from now on.
Branch: `fix/windows-unit-test-compat`.

## State after rebase (2026-08-24, baseline origin/staging c8c15b8d02)

After rebasing onto the latest staging the full unit test run is **9 failed / 12444 passed**, with no crash. The remaining makeup:

| Category | Count | Description |
| --- | --- | --- |
| Windows process tree reclaim leftovers | 3 | `forgeAgentProcessManager`; the lifecycle fixtures work has fixed this item from 8 to 3 |
| staging existing drift (fails on any platform) | 3 | The `formatCanonicalPluginName` assertions of the settings MCP/skill/subagent scope badge; `a9263f3d03` removed that call from the list component without syncing the test, and business triage is needed |
| Cross-platform drift | 2 | `feedbackHttpClient`, `stdioDesktopPresentationSurface` (see below) |
| flaky (load timeout) | 1 | `appUsagePanel`, passes when run alone |

Handled along with the rebase: staging's CUA single-package merge (the broker's 51 files merged into `@spark/cua`)
removed `launchSocketPath` / `reservedTransport` (the rendezvous `.pending` handover mechanism),
the local windowsCuaDevHelperHost / node.ts and related tests are aligned with the new API (a Windows named pipe
has no fs handover semantics, socketPath is the only source of truth; caller_timeout always fails closed as warming up).

## Environment facts (read this section first)

| Fact | Impact |
| --- | --- |
| The repo has `core.autocrlf=true`, and workspace text is CRLF | All tests that "read source and assert fragments" must normalize line endings |
| Git Bash injects `/usr/bin` (GNU tar 1.35) at the very front of PATH | GNU tar treats `C:` in archive arguments as a remote host; macOS/Linux commands such as `zip`/`ditto` are missing |
| On the real Windows user PATH, System32 comes first (bsdtar) | The product uses bsdtar on user machines; the test environment must restore the same order in vitest.setup.ts |
| NTFS does not keep the POSIX exec bit (0o111 is always 0) | exec bit assertions take effect only on POSIX hosts |
| Windows cannot delete the directory where any process's cwd sits; renaming the same target while an open handle is held gives EPERM | The teardown order of child-process lifecycle tests has hard constraints |
| `node:fs` globSync returns backslash paths on Windows | glob results must be normalized before prefix filtering |
| The product control endpoint uses `\\\\.\\pipe\\...` named pipe on Windows | IPC tests must build the endpoint per platform, and skipping the product chain because a POSIX socket fixture reports EACCES on Windows is forbidden |

## The 8 fixed root-cause categories and rules

1. **CRLF (16 cases / 12 files)**: added `packages/{ui,desktop}/test/readSourceText.ts`
   (`\r\n → \n` after reading). Rule: contract tests must read source through `readSourceText` /
   `readSourceTextAsync`, and a bare `readFileSync + toContain(multi-line fragment)` is forbidden.
2. **Fixture injecting Windows paths produces invalid JSON (7 cases)**: placeholder replacement must replace the placeholder together with its quotes
   by the output of `JSON.stringify(path)`, and a bare path must not be `replaceAll`ed into a JSON string.
3. **GNU tar / zip / ditto (21 cases)**:
   - vitest.setup.ts puts System32 first in PATH (on Windows when System32 has tar.exe);
   - the product `stageRelease` writes zip with `tar -a` on Windows (**a real product bug fix**,
     since the Windows machine has no `zip` command); POSIX hosts keep `zip`;
   - tests build zip fixtures with `tar -acf` on Windows; cases depending on `ditto` are skipped on win32.
4. **Unix socket / macOS-only chains (about 50 cases)**: the CUA permission proxy is macOS/Linux only
   (.app / LaunchServices / codesign / ps+SIGTERM), and the related describe/it use
   `describe.skipIf(process.platform === "win32")` with the reason noted; platform-independent pure logic
   groups keep running. The Spark Server control channel does not belong to this category: the Windows product implementation uses a named
   pipe, and tests must cover it with `resolveServerLayout(...).controlEndpoint` or an equivalent platform endpoint
   helper. Rule: a skip must state "why the product does not support Windows", and a skip without a comment is forbidden.
5. **Path separators (about 20 cases)**: for cases that mock POSIX-style input, the expected values are built from the same source as the product
   (`join` / `resolve` / `path.delimiter`), verifying concatenation semantics rather than the separator glyph.
   Exception: for POSIX literals hardcoded by the product (such as the flatpak export path) the expectation keeps the literal.
6. **exec bit assertions (3 places)**: wrapped in `if (process.platform !== "win32")`.
7. **pdfjs cMapUrl (1 case, also a suspected source of 0xC0000005)**: the Node factory reads the cMapUrl concatenated path with fs.readFile;
   the only cross-platform workable form is "forward-slash fs path + /".
   Neither a `file://` URL nor a backslash path works (verified by testing).
8. **teardown EPERM**: the rm in test teardown gets `maxRetries/retryDelay` (Node's official
   Windows file-lock mechanism). Note: **retry cannot save a long-held handle** (see below).

## Known unfixed (needs a dedicated effort, do not patch blindly)

### Windows process tree reclaim is incomplete (currently the largest remaining failure source)

Symptom: `forgeAgentProcessManager` (8 cases) reports
`runtime process tree cleanup incomplete; remaining pid=...`; its derived effect makes
`forgeAgentService(.v4)` / `localServicesRemoteAuthority` / `daemonRegistration`
(about 32 cases) hit EPERM when afterEach deletes the temp directory - **when the agent child process has not fully exited,
it occupies the directory as its cwd, and Windows cannot delete the cwd directory of any process** (verified with a minimal repro:
process alive → EPERM always fails; after exit → deletion succeeds).

The design semantics of the Windows branch of `processTreeTerminator.ts` (taskkill /T /F + fail-closed identity verification)
need a full investigation before touching it; patches such as "blindly sleep before deleting the directory" or "skip identity verification" are forbidden.
Investigation entry: `cleanupManagedProcessForShutdown` → `forceTerminateWindowsProcessTree`
→ the leftover reporting of `processTreeWaiter`; capture the actual taskkill output and the exit timing.

### Product design gap: Project Memory stable read vs Windows rename

The premise of `projectMemoryStableRead`, "the reader holds an O_RDONLY handle and the concurrent side atomically renames to update",
does not hold on Windows: renaming the same target while an open handle is held always gives EPERM (verified by a minimal repro).
The test side has been changed to a "rename first, then open" order consistent across both platforms, but **the product will still hit it in real Windows concurrent scenarios**;
a Windows branch needs to be designed (e.g. when rename fails, degrade to copy+truncate, or add retry on the write side).
After the fix, restore the original mock order as a regression.

### 3 real cross-platform failures (not Windows problems, need business triage)

- `stdioDesktopPresentationSurface`: expects the assembly to pass `presentationSurface: "desktop"`,
  `packages/server/src` has no such field (the services layer has it);
- `feedbackHttpClient`: SPARK_ENV=test expects base `forge.z.ai`, actual `forge.z.ai`;
- `useCodingPlanQuotaResetUi`: the mock received `builtin:personal-granted`, expected `builtin:team`.

### Intermittent 0xC0000005

During a full run a vitest worker occasionally crashes natively (reproduced once this round before the pdfjs CMap case was fixed).
It has not reproduced after the pdfjs fix, but there is no conclusion; if it reproduces, first investigate that case and the native module load order.

## Security note

(Historical record) When `changelogAiClient` failed, vitest printed the full real environment variables (including API key,
JWT) into the test output; that test was deleted along with staging `b232f93ab1` removing the custom changelog pipeline,
but the behavior "a vitest assertion failure prints the whole mock argument object" remains - any test asserting spawn
options should avoid putting the real env into a diffable object. Local debug logs must be cleaned up promptly,
and credentials that were leaked should be rotated.

## Regression constraints added after Rebase (2026-08-21)

- A JSON-format Windows service descriptor must first be `JSON.parse`d and then have its fields asserted; matching raw backslash paths
  directly in the serialized text is forbidden.
- Test temp paths must be built with `join`; the PATH in fixtures must be built with `path.delimiter`.
- macOS CUA tests fall into two classes: pure logic tests that can inject the platform pass `platform: "darwin"` explicitly;
  test groups depending on the real Darwin native ABI are explicitly skipped on Windows, and platform-independent policy tests keep running.
- Repo Wiki JSON state must go through the shared atomic write utility, to avoid cancel/generate concurrently reading half a JSON.
- Coding Plan history/read dedup must include the provider/organization/project scope, and using only
  `usedAt` is forbidden, otherwise the same timestamp makes different plans swallow each other's reports.
- When a test simulates background lifecycle writes through a timer, it must hold that Promise and await it before teardown;
  temp file names must be unique, and fire-and-forget writes to a fixed `.test.tmp` are forbidden.
- The atomic replacement scenario of "renaming over the target file while holding a read-only handle" holds only on POSIX; Windows
  returns `EPERM` by the file sharing mode, and such POSIX-semantics tests must be isolated explicitly and cannot pass for a cross-platform contract.
