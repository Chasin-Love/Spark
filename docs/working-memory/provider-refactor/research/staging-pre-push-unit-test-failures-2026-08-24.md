# staging pre-push Unit Test Baseline Failure Report (2026-08-24)

> **Environment re-check note:** the intranet asset service was reached through the MacBook Pro's restricted SSH forwarding, and a full
> `pnpm bootstrap` ran successfully with the repo-locked **Node v24.14.0 + pnpm 10.33.2**. install, the Desktop
> `node-pty` rebuild, the Agent/CUA bundle, the native-search-tools download and verification, the workspace build and
> the Desktop build all succeeded, and bootstrap's final exit code was 0. Re-running the 7 files below still gave
> **30 failures, 128 passes, 4 skips**, with the failure set completely unchanged. So a missing install, an incomplete bootstrap,
> intranet download failures and Node minor-version differences are all ruled out.

## Summary

Verified the latest `origin/staging` in an independent detached worktree on a local Linux environment:

- staging SHA：`0e867f1323`（`Merge branch 'fix/tool-call-display-consistency' into 'staging'`）；
- ran the 9 test files that errored in the full pre-push test suite in a targeted way;
- staging actual result: **30 failures**;
- Provider Refactor current branch result: **32 failures, 12,366 passes, 25 skips**;
- the two share the same 30 Windows packaging, macOS notarization and CUA failures;
- the current branch's 2 extra Settings source-guard failures were already fixed by staging commit `4f0b024f73`;
- so the bulk of the Provider Refactor pre-push failures is not introduced by this Provider rework, and the latest staging cannot pass that gate in the same environment either.

## Environment

```text
OS: Linux
First verification Node: v24.19.0
Re-check Node: v24.14.0 (repo-locked version)
pnpm: 10.33.2
Repo expected Node: 24.14.0
Vitest: 4.1.4
staging: 0e867f1323
```

The verification used an independent staging worktree and did not modify the Provider Refactor current workspace. The CUA catalog version does not differ between staging and the current
branch; the Services CUA tests reuse the same installed catalog dependency.

## The 30 Failures of staging

### 1. Windows release packaging: 2

Files:

- `packages/spark-server-cli/test/releaseInstaller.test.ts`
- `packages/spark-server-cli/test/packaging.test.ts`

Failing cases:

```text
release installer
  × installs a Windows zip and writes a launcher that is safe for quoted paths

stageRelease
  × stages a Windows target with a cmd launcher and zip archive
```

Representative errors:

```text
Error: spawn zip ENOENT
```

### 2. macOS notarization: 3

File: `packages/desktop/test/notarizeMacosScript.test.ts`

Failing cases:

```text
× a test-environment DMG with a TEST suffix should also be able to enter the notarization flow
× retries transient notary upload failures before continuing
× a formal release missing the post-install app acceptance path should not judge notarization as successful
```

Representative errors:

```text
scripts/notarize-macos.sh: line 92: integer expression expected
[notarize] dmg not found ... for arch=arm64
```

On Linux the script treats the `stat` output as an integer and then misjudges the test DMG as nonexistent.

### 3. Desktop CUA identity: 2

File: `packages/desktop/test/cuaHelperDevIdentity.test.ts`

Failing cases:

```text
× skips import entirely when the identity is already trusted and listed
× reuse-branch success returns without scope errors and reports persist state
```

Representative errors:

```text
expected security import calls to have length 0, but got 1
expected result.ok to be true, but got false
```

### 4. Desktop CUA System Settings watcher: 8

File: `packages/desktop/test/cuaSystemSettingsWindowWatcher.test.ts`

Failing cases:

```text
× parses a JSON line into the latest bounds
× reassembles bounds split across chunk boundaries
× keeps only the last line when several arrive in one chunk
× picks the largest layer-0 window so modal sheets do not hijack the anchor
× reports null once the settings window closes (empty array)
× fails open when the process exits or errors
× never spawns twice and kills the child on stop
× does not throw when the binary is missing (spawn throws synchronously)
```

Representative errors:

```text
expected watcher.latest() to equal window bounds, received null
expected spawnProcess to be called once, received 0 calls
expected error event not to throw, but Error: ENOENT was thrown
```

### 5. Services CUA Node Helper: 10

File: `packages/services/test/cuaPermissionBrokerNodeHelper.test.ts`

Failing cases:

```text
× does not expose missing or non-function raw-input/PiP exports from a legacy addon
× kills a timed-out capture, cleans its temp dir, and allows the next request
× serves observation/screen/clipboard methods behind the token over a real socket
× rejects an unauthenticated method call (helper requires the token)
× self-terminates (startup-claim watchdog) when no client claims it within the TTL
× does not report startup-timeout termination when an admitted action cannot drain safely
× freezes an unclaimed startup epoch before late authenticate + broker_info can pass health
× retries an explicit terminal stop after timeout until the admitted action drains
× terminal stop cancels a window-scoped native hold without waiting its 30s duration
× does not self-terminate once a client has authenticated (claimed)
```

Representative errors:

```text
preventActivation must stay fail-closed: expected function to be undefined
expected captureWindowPng(...) to return PNG bytes, received null
TypeError: native.probeAccessibility is not a function
```

### 6. Services CUA Helper Host: 5

File: `packages/services/test/cuaPermissionBrokerHelperHost.test.ts`

Failing cases:

```text
× permission refresh restarts the process but reuses the socket/token, and deletes the marker only after a successful verification
× marker complete keeps the handle after the first failure, and a retry only cleans the marker without restarting the healthy H2
× an external stop cleans the pending refresh marker after the old transport confirms retirement
× when H1 of a permission refresh does not respond to TERM, SIGKILL and H2 launch are forbidden, and the marker is kept
× when the H2 launch of a permission refresh fails, fail closed; the next time can only be fresh and returns reused=false
```

Common error shape:

```text
CuaHelperError: Failed to verify the live Spark Computer Use process identity
Caused by: ENOENT: no such file or directory,
rename '<socket>.pending' -> '<socket>'
```

## The 2 Extra Failures of the Current Provider Refactor Branch

Files:

- `packages/ui/test/settingsSubagentRowContent.test.ts`
- `packages/ui/test/settingsSkillScopeBadge.test.ts`

Failing cases:

```text
× uses the shared scoped resource-list structure
× does not repeat scope metadata beside the skill name in Plugin
```

These two already pass on `origin/staging@0e867f1323`. The corresponding staging fix commit:

```text
4f0b024f73 fix(ui): update the source guard assertions to resolvePluginDisplayName
```

So after merging the latest staging, the count is expected to drop from 32 to 30, but that cannot make the pre-push gate green as a whole.

## Reproduction Commands

Full pre-push:

```bash
pnpm verify:pre-push
```

Run only the 7 files that still fail on staging:

```bash
pnpm exec vitest run \
  packages/spark-server-cli/test/releaseInstaller.test.ts \
  packages/spark-server-cli/test/packaging.test.ts \
  packages/desktop/test/notarizeMacosScript.test.ts \
  packages/desktop/test/cuaHelperDevIdentity.test.ts \
  packages/desktop/test/cuaSystemSettingsWindowWatcher.test.ts \
  packages/services/test/cuaPermissionBrokerNodeHelper.test.ts \
  packages/services/test/cuaPermissionBrokerHelperHost.test.ts
```

## Conclusion

The current Provider Refactor's targeted Provider, Adapter, Bootstrap, Services, Protocol and UI regressions all pass; what blocks the
force-with-lease push is the repo pre-push hard gate on the full unit tests. The latest staging reproduces 30 of them in the same environment,
so these cross-platform/CUA baseline tests need a separate fix or adjustment and cannot be attributed to the Provider Refactor.

## Fix Design

These 30 are cross-platform test-gate defects, and the fix does not change the product semantics of CUA, release or Provider:

- the Windows ZIP archive switches to the repo's async Node implementation and no longer requires the `zip` command preinstalled on the test machine or the release builder;
- the notarize script's mtime read is compatible with both BSD/macOS and GNU/Linux `stat`;
- the platform seam of the macOS identity and System Settings watcher tests must reach the internal helpers;
- the macOS Node Helper contract tests explicitly pin `darwin`, and the cross-platform broker tests' fake native fills in the current platform ABI;
- the Helper Host state machine tests that do not start a real broker socket explicitly close the transport rendezvous, to avoid the temp directory length deciding the test branch;
- all fixes stay fail-closed and do not hide cross-platform failures by skipping whole test groups.

## Fix Results

On 2026-08-24 the fix was completed per the design above: the original 7 failing files got `158 passed / 4 skipped` on Linux,
and all original 30 failures disappeared. At the same time, the generation and safe extraction of the Windows ZIP were unified into an in-process async implementation, removing the
release machine's mistaken dependency on the system `zip` and GNU tar reading ZIP. The other two UI source-guard drifts of the current branch adopted the assertion result of the existing staging fix
`4f0b024f73` in sync, without changing the UI product implementation.
