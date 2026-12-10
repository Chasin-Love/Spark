# Windows Browser Import Asynchronous Pipe Wait Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the Windows Chrome App-Bound Cookie import failing invariably because a synchronous server-side pipe calls the async wait API before the controller handshake.

**Architecture:** Keep the existing process and identity boundaries of broker → elevated controller → `LocalSystem` service; only switch the server-side named pipe created by `CreatePipeServer` to `PipeOptions.Asynchronous`, so the existing bounded `BeginWaitForConnection` / `EndWaitForConnection` wait works legally. The client keeps connecting synchronously, and the ACL, timeout, exact PID, image-path, and one-time token checks all stay unchanged.

**Tech Stack:** C#/.NET Framework `System.IO.Pipes`、TypeScript、Vitest、pnpm

## Global Constraints

- Every server-side named pipe that implements a bounded wait through `BeginWaitForConnection` / `EndWaitForConnection` must be created with `PipeOptions.Asynchronous`; client connections stay synchronous.
- Do not widen the pipe ACL, remove the timeout, loosen the PID/image-path/token checks, or change the broker → controller → `LocalSystem` service identity boundaries.
- Failure reasons stay only in the local security log; the UI, IPC, and public error codes are unchanged.
- Do not read, log, or commit real Cookies, the Chrome master key, pipes/tokens, PIDs, or the helper's raw stdout.
- `pnpm typecheck` and `pnpm lint` must run; if a known unrelated baseline failure is hit, record the full command, the failing files, and the supplementary verification results for the scope this change affects.

---

### Task 1: reproduce the sync/async mode mismatch with a source contract

**Files:**
- Modify: `packages/desktop/test/windowsChromeAppBoundKey.test.ts`
- Test: `packages/desktop/test/windowsChromeAppBoundKey.test.ts`

**Interfaces:**
- Consumes: the `CreatePipeServer`, `ConnectPipeClient`, and `WaitForConnection` source in `Program.cs`.
- Produces: a BS-030 native source contract locking in the server-side `PipeOptions.Asynchronous`, client-side `PipeOptions.None`, and the existing async wait calls.

- [ ] **Step 1: write a failing regression test**

Add inside the `windowsChromeAppBoundKey` describe:

```ts
it("creates the server named pipe in asynchronous mode to support bounded waits", async () => {
  const source = await readFile(
    join(import.meta.dirname, "../native/windows-browser-import-helper/Program.cs"),
    "utf8",
  );
  const serverStart = source.indexOf("private static NamedPipeServerStream CreatePipeServer");
  const clientStart = source.indexOf("private static NamedPipeClientStream ConnectPipeClient");

  expect(serverStart).toBeGreaterThanOrEqual(0);
  expect(clientStart).toBeGreaterThan(serverStart);
  const serverSource = source.slice(serverStart, clientStart);
  expect(serverSource).toContain("PipeOptions.Asynchronous");
  expect(serverSource).not.toContain("PipeOptions.None");
  expect(source).toContain(
    '".", pipeName, PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Impersonation',
  );
  expect(source).toContain("pipe.BeginWaitForConnection(null, null)");
});
```

- [ ] **Step 2: run the targeted test and confirm RED**

Run:

```powershell
pnpm exec vitest run packages/desktop/test/windowsChromeAppBoundKey.test.ts
```

Expected: the new test fails at `expect(serverSource).toContain("PipeOptions.Asynchronous")`; all other existing tests pass. The failure must come from the current `CreatePipeServer` using `PipeOptions.None`, not a path, syntax, or fixture error.

### Task 2: minimally fix the server pipe open mode

**Files:**
- Modify: `packages/desktop/native/windows-browser-import-helper/Program.cs:1054-1062`
- Test: `packages/desktop/test/windowsChromeAppBoundKey.test.ts`

**Interfaces:**
- Consumes: Task 1's BS-030 source contract.
- Produces: an asynchronous server-side `NamedPipeServerStream` still returned by `CreatePipeServer(string, bool, bool)`; the method signature and callers are unchanged.

- [ ] **Step 1: write the minimal implementation and the Chinese root-cause comment**

Replace only the server-side constructor arguments:

```csharp
        return new NamedPipeServerStream(
            pipeName,
            PipeDirection.InOut,
            1,
            PipeTransmissionMode.Byte,
            // Bugfix reason: WaitForConnection implements a hard timeout with Begin/End async wait; a synchronous pipe throws
            // InvalidOperationException directly before the controller/service connects, so Cookie decryption never starts.
            PipeOptions.Asynchronous,
            4096,
            4096,
            security);
```

Do not modify `ConnectPipeClient`'s `PipeOptions.None`, and do not change the ACL, `PipeTimeoutMs`, `VerifyPipeClient`, or token read/write.

- [ ] **Step 2: run the targeted tests and confirm GREEN**

Run:

```powershell
pnpm exec vitest run packages/desktop/test/windowsChromeAppBoundKey.test.ts
```

Expected: 14 tests passed; the BS-030 test proves the server is async, the client is sync, and `BeginWaitForConnection` is kept.

- [ ] **Step 3: compile the Windows helper**

Run:

```powershell
pnpm --filter @spark/desktop prepare:browser-import-helper
```

Expected: output `[browser-import-helper] built ...zcode-browser-import-helper.exe`, with the C# comments and `PipeOptions.Asynchronous` accepted by the current Roslyn/.NET Framework toolchain.

- [ ] **Step 4: update the verification status**

In `docs/browser-use/2026-07-13-browser-settings-spec.md`, change the BS-030 coverage status from:

```markdown
source contract pending; signed real-machine re-verification pending
```

to:

```markdown
source contract automated; helper compiled; signed real-machine re-verification pending
```

In the same document's Windows real-machine evidence section, add: the latest signed build records `controller_handshake_failed`; an isomorphic .NET runtime probe confirms `PipeOptions.None` calling `BeginWaitForConnection` throws "Pipe is not opened in asynchronous mode"; the workspace helper fix has compiled, real Cookies and the master key never entered the logs, and a smoke test on the next signed build is still needed.

### Task 3: mechanical verification, cleanup, and delivery

**Files:**
- Delete: `.tmp-controller-lifecycle-probe.ps1`
- Delete: `.tmp-controller-lifecycle-probe-result.txt`
- Delete: `.tmp-cross-account-path-probe.ps1`
- Delete: `.tmp-cross-account-path-probe-result.txt`
- Delete: `.tmp-cross-account-pipe-probe.ps1`
- Delete: `.tmp-cross-account-pipe-probe-result.txt`
- Delete: `.tmp-cross-account-pipe-probe-result.txt.client`
- Verify: repository-wide TypeScript and lint targets

**Interfaces:**
- Consumes: Tasks 1-2's tests, helper source, and the updated BS-030 status.
- Produces: no temporary probes, a reviewable bugfix commit, and a pushed branch.

- [ ] **Step 1: run typecheck on the affected scope**

Run:

```powershell
pnpm exec tsc -p packages/desktop/tsconfig.host.json --noEmit
```

Expected: PASS。

- [ ] **Step 2: run the repo-mandated typecheck**

Run:

```powershell
pnpm typecheck
```

Expected: PASS; if it still hits the repo's pre-existing E2E `expect` direct-dependency gap, only record the specific files, and prove this round's desktop host/test scope with Step 1 and the targeted tests.

- [ ] **Step 3: run the repo-mandated lint**

Run:

```powershell
pnpm lint
```

Expected: 0 errors; existing warnings must be unrelated to this change, and new files must not produce warnings.

- [ ] **Step 4: rerun the targeted tests and compile, and check the diff**

Run:

```powershell
pnpm exec vitest run packages/desktop/test/windowsChromeAppBoundKey.test.ts
pnpm --filter @spark/desktop prepare:browser-import-helper
git diff --check
git status --short
```

Expected: 14 tests passed; helper built; `git diff --check` passes; the status contains only the plan, tests, `Program.cs`, and the spec status update.

- [ ] **Step 5: clean up the temporary runtime probes**

Delete the three `.ps1` files with `apply_patch`, and after confirming the paths are all under `C:\Users\dev\z-code`, delete the four `.txt` result files. Run `git status --short` again; no `.tmp-*` may remain.

- [ ] **Step 6: commit the implementation**

Run:

```powershell
git add -- packages/desktop/test/windowsChromeAppBoundKey.test.ts packages/desktop/native/windows-browser-import-helper/Program.cs docs/browser-use/2026-07-13-browser-settings-spec.md docs/superpowers/plans/2026-07-17-windows-browser-import-asynchronous-pipe-wait.md
git commit -m "fix(desktop): open browser import server pipes asynchronously"
```

Expected: the Conventional Commit succeeds; no temporary probes or unrelated files staged.

- [ ] **Step 7: push the current branch**

Run:

```powershell
git push origin feat/browser-use-web-app
```

Expected: `origin/feat/browser-use-web-app` updated to the implementation commit; if pre-push only hits the recorded unrelated baseline failures, report the concrete evidence first and do not bypass the hook on your own.
