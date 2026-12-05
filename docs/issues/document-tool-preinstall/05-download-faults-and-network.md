# 05 - Download faults and network policy

Status: done

## Parent

[01 — 桌面文档工具预装：LibreOffice](01-libreoffice-preinstall.md) (01 - Desktop document tool preinstall: LibreOffice)

## What to build

Make the preparation process reliable under real network conditions and all kinds of faults: failures report the real reason, and no half-finished artifact is ever published.

- Add an HTTP fault service for E2E: it can drop connections mid-download, throttle, and return error status codes. Existing E2E only has per-file-replacement faults and a proxy that injects no faults.
- The preinstall-tools process reuses the Host's existing proxy and custom-certificate network adapter, built from the machine's settings.
- Download URLs follow the Source Server resources' domestic/overseas dual-CDN candidates and ordering rules, trying the next candidate in turn on failure.
- Check available disk space before starting a download.
- Any verification failure refuses publication and never executes the bad resource: digest mismatch, truncated package, platform mismatch, missing required files.
- Failure reasons map to the seven classes in the spec copy table (network unreachable, download interrupted, insufficient disk space, file verification failed, extraction failed, run check failed, current system unsupported).
- At App launch, clean up temp install directories left by the previous abnormal exit. Unfinished files left by an abnormal exit are not treated as installed, and no resume continues from them.

## Acceptance criteria

- [x] LOP-08: quitting the App mid-download and restarting, the unfinished resource is not considered ready; leftover temp directories are cleaned; with the toggle on it re-downloads, with it off it does not auto-download.
- [x] LOP-11: on interrupted response, unreachable network, insufficient disk, or extraction failure, the card shows the corresponding copy and "Retry"; no half-finished executable path exists; existing complete installs are unharmed.
- [x] LOP-12: on digest error, truncated package, platform mismatch, or missing required files, verification fails, ready is not shown, and the bad resource is not executed.
- [x] LOP-13: downloads succeed in a controlled environment with a proxy and custom certificates; when the primary CDN is unreachable, the fallback CDN is used; errors are attributable, with no implicit bypassing of configuration.

## Blocked by

- [03 — 预装工具进程与后台准备闭环](03-preinstall-process-tracer.md) (03 - Preinstall-tools process and background preparation loop)

## Verification

All done on a local macOS arm64 machine.

- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`. If the fault service is added as an engineering tool, add its regression tests first.
- Desktop E2E: cover LOP-08, 11, 12, 13 with the fault service, a controlled proxy, and a self-signed certificate; insufficient disk is reproduced with an isolated directory quota or a controllable space check.
  New cases are promoted per [E2E 用例生命周期](../../../.agents/skills/e2e-case-lifecycle/SKILL.md) (E2E case lifecycle).
- Runtime evidence: each fault comes with a log excerpt showing the phase, resource identity, error, and operation correlation.

## Comments

### 2026-10-28 - Done

- Implementation commit: `ed15b5f53bb`; based on the completed 04's `52bc33a51a5`, already synced with the integration branch.
- Downloads run candidate by candidate in manifest order, cleaning up this attempt's files on failure; each candidate recomputes size, SHA-256, and progress.
  Overlong/normal truncation counts as verification failure, disconnection as download interrupted, ENOSPC preferentially as insufficient disk; when all candidates fail, the deepest real reason is kept.
- Each preparation recreates the existing Host network adapter, and the whole candidate sequence shares one network policy; it is released after the response body ends.
  The real private-CA case failed first, then after saving the CA through the settings UI, the retry succeeded in the same preinstall process, with no bypassing via global trust or direct connection.
- Spec 01 was updated first: candidate error priority, the space check, and the network policy lifecycle were made explicit.
  This ticket consumes ordered absolute URLs; regional candidate assembly is done by 11, reusing Source Server's Chinese-language-and-UTC+8/explicit-root-first rule, with no CDN addresses fabricated.
- Checks pass: root `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors),
  `pnpm architecture:check --changed`（0 violation）；E2E typecheck、fixture check；
  the engineering fault service 3/3, changed-code format, diff, and competitor-term checks. No CLI implementation changed, so no extra CLI checks ran.
- Local macOS arm64, App 3.16.3, final serial replay run
  `desktop-e2e-20261027193509097-p38831-d00ba9b76fd315d9`: the 05 fault matrix, 04 control regression, and 03 startup recovery regression, 3/3 PASS in total.
  Coverage: the seven failure classes, corrupted resources not executed, old complete directories kept, re-download after quit, no resume, no download when auto-preinstall is off, chunk-by-chunk progress, proxy CA, and candidate fallback.
- Red-light run `desktop-e2e-20261027191646229-p25985-c689fc4ec4b9e2aa`: the old implementation still showed ready facing a 1 TiB space requirement.
  The new implementation judges insufficiency with a real statfs and never exhausts the disk. A batch run once exposed an EEXIST from fixtures sharing a directory; the engineering regression reproduced it first, then it changed to a per-launch independent directory; the final batch run passed.
- New candidate: `conversation-session/manual-review/pending/conversation-session-preinstalled-tools-faults.test.ts`.
  It stays pending human review, not promoted or counted as formal coverage. The corresponding report, screenshots, HTTP/TLS records, and per-fault logs are saved in the local evidence directory; cleaning the worktree will not lose them.
- Unverified: real CDN regional routing and downloads, real LibreOffice, other desktop systems/architectures; left to 09/11/12 respectively.
  The small test package here only proves the preparation and fault boundaries, not that real document conversion and resource-package acceptance are complete.
