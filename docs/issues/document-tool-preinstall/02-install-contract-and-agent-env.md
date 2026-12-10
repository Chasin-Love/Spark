# 02 — Install Contract and Agent Environment Injection

Status: done

## Parent

[01 — Desktop Document Tool Preinstall: LibreOffice](01-libreoffice-preinstall.md)

2026-10-28 revision: the Host injects the install-record path only when it has a current-platform release target; with no target it does not inject. The internal unavailable locator is unpublishable; the variable only locates the program and decides neither fallback nor install permission.

## What to build

First settle the contract shared by the preinstalled-tool process, the unified invocation script and the conversion tool, then let the local Agent find the install record's location in any session.
Once done, the three later tracks (03 preinstalled-tool process, 07 unified invocation script, 09 conversion tool) can start in parallel without each guessing the format.

- The resource manifest, install record, install directory layout, archive format and run check have strict typing and runtime validation.
  - For manifest fields see the spec's "Resource Production, Publishing and Local Install": tool version, system and architecture, download-URL candidates, archive format, byte size, SHA-256, entry, required files, run check.
  - The install record only points to the current target version; writing the install record is the sole publish point.
- The install root directory differs by release channel (stable, preview, dev), with the resolution rule implemented in exactly one place, shared by the Host, the preinstalled-tool process and tests.
- The new Agent environment variable is first defined in the CLI design document - purpose, precedence, error behavior and test coverage - then implemented.
- The Host injects this variable into the local Agent only when the current build has a local-platform target; the value is the fixed path of the current build target's install-record file for this release channel, independent of install state; it is injected as usual even when the install record does not exist yet.
- Remote workspaces (SSH, WSL, Docker), the Web server and the standalone CLI do not inject this variable.

## Acceptance criteria

- [x] The manifest and install-record contract covers every field listed in the spec; inputs with missing fields, wrong types or an unknown platform are rejected by runtime validation.
- [x] Stable, preview and dev builds on the same machine resolve to different install root directories, with only one resolution implementation.
- [x] The CLI design document defines this environment variable, consistent with the implementation.
- [x] In a local session with a target, the Agent's Bash commands can read the variable; new commands issued after the Bash snapshot is built can still read it (preparing for LOP-16).
- [x] With a target but no install record yet, injection still happens as usual; without a target and in remote workspaces it is not injected (remote-run verification limits in Comments).
- [x] No change to the App <-> Agent protocol, no change to the system prompt.

## Blocked by

None (can start immediately)

## Verification

All done on local macOS arm64.

- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`; on the CLI side ran `pnpm --dir apps/spark-cli typecheck`, `lint` and affected tests.
- CLI test: after building the Bash snapshot, execute a new command and assert the variable value is the expected path.
- Desktop E2E (provider replay): in a local session have the Agent run a command that reads the variable, asserting the output path. The new case follows
  the [E2E case lifecycle](../../../.agents/skills/e2e-case-lifecycle/SKILL.md): pending review, replay evidence, manual review, then promotion.
- Remote non-injection: verify with the existing remote E2E environment; when the environment is unavailable, list it as unverified rather than writing it as passed.

## Comments

### 2026-10-28 — Authorized Target-Address Isolation Revision

The user approved the current target identity entering the fixed record address, removing chat startup's dependency on tool-directory health. The contract was first updated in 01 and the CLI spec; the single environment variable, single owner, same-session continuation and release-level delete protection are kept.

- The current record is `records/<resourceId>/<version>-<platform>-<arch>/installation.json`; with no target it is the unpublishable `unavailable/installation.json`. Main's same-source static config goes to both Host and worker; the Host does not wait for tool initialization.
- The unified script strictly verifies address identity and the version directory; the usage marker and delete gate stay at the release root; all four scripts were modified upstream first and then synced, without changing the unmanaged legacy fallback, POSIX subtree cleanup or Python 3.9 exit semantics.
- Root typecheck, lint, architecture; CLI typecheck (33/33), lint, install-contract and four-plugin invocation tests (4/4); affected projects (35/35) pass. Upstream Python 3.12 runtime 25/25, migration 6/6; on Python 3.9, 24 passed and 1 skipped for missing openpyxl; packaging and the 36-plugin check pass.
- Local pending Desktop replays: startup/env/tracer/delete 4/4, run `desktop-e2e-20261027235532815-p93185-269610ead2701322`; controls/faults/clear-data/release-isolation/empty 5/5, run `desktop-e2e-20261027235927536-p98069-7adb086fc7595c67`. Not promoted; real remote and Windows/Linux runs not re-verified.
- This round's increment and full evidence were externalized and handed to integration; it depends on existing uncommitted plugin functionality, so the inherited 112 files are not mixed into a separate commit. The final integration commit is recorded by the integration ticket.

### 2026-10-28 — Complete

- Implementation commits: `18d4df69d47`, `5f378dd2932`. The baseline fix `d2a08f9e74e` was merged in,
  that prerequisite commit only moves existing CLI model types, removing the original max-lines lint blockage.
- Shared contract: `packages/shared/src/preinstalled-tools/contract.ts`, `node.ts`; CLI spec:
  `apps/spark-cli/docs/design/v2/preinstalled-document-tools.md`. The Desktop Local Host injects the fixed record path,
  remote and Web assembly do not inject; the Agent spawn boundary clears inherited same-name values.
- Spec 01 was updated before implementation: unified tar.gz, release-identity directory and strict record format; to preserve the official macOS `.app` signature,
  an optional `resourceBasePath` pointing to the install's private resource view was added. To avoid identity confusion on reinstall after deletion,
  the install record gains an `installationId` UUID regenerated on every publish, and defines the `usage` and `deletion-gate` paths.
  It also pins down 03's startup barrier and 06/07's invocation and deletion timing, adding no timer or task-resume mechanism.
- Verification passed: root `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors),
  `pnpm architecture:check --changed` (0 violations); Desktop `typecheck:e2e`, fixture check;
  CLI typecheck 33/33, CLI lint (71 pre-existing warnings, 0 errors); CLI install-contract / Bash-snapshot tests 16/16;
  `desktopProductIdentity.test.ts` project tests 10/10; changed-file format, diff and competitor-word checks.
- Local macOS arm64, App 3.16.3, case-local provider replay: candidate
  `conversation-session/manual-review/pending/conversation-session-preinstalled-tools-env.test.ts` 1/1 PASS，
  run `desktop-e2e-20261027170812440-p41550-303967f8a4a678bc`。
  The control run `desktop-e2e-20261027170042925-p34497-0a17d0562a7195d3` with Host injection removed
  fails on the empty-record-path assertion as expected. Evidence is the corresponding `.e2e-artifacts/<runId>/` screenshots, logs and `lop-env-continued.png`;
  also saved separately in the local coordination directory, so cleaning the worktree will not lose it. The candidate still awaits manual review, not promoted or counted into formal coverage.
- Environment fixes: the new worktree's cached esbuild was missing files, restored from the same-version npm package; one replay failed Host startup because a concurrent
  `tsc -b` overwrote the Desktop build output; it succeeded after switching to serial checks, with no product workaround logic added.
- Unverified: real remote SSH/WSL/Docker non-injection, Windows/Linux runs. This ticket only verifies the locator contract,
  not install transactions, deletion races, real LibreOffice conversion, fonts or CDN acceptance; those are owned by later tickets respectively.

### 2026-10-28 — Final Commit Record

- Final integration commit: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`. The target record address and the 07/08 helper consumption contract were committed as a pair; this round's 9/9 Desktop evidence and the real-package original-session continuation evidence were reused. Final root typecheck, lint, architecture, CLI checks and the 87/87 intersection project checks pass.
