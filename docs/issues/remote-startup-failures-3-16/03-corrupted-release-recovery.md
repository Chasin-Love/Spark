# Installed release cannot self-heal after corruption

Status: done

Belongs to: [01 分诊记录 (triage record)](01-source-server-startup-failure-triage.md) category D.

## Symptom

ZCT-2112751986554916864, ZCT-2112751995913146368, ZCT-2112751992984584192, ZCT-2112751990526722048 (same user, same device, submitted repeatedly within 1 second):
Windows desktop 3.16.2 over an SSH connection reports `node:internal/modules/run_main:92` after `Starting Source Server`
(`ERR_INVALID_PACKAGE_CONFIG`, Node v22.16.0 is the in-package runtime), and retries keep failing.

## Root cause (confirmed 2026-10-24)

"Cannot self-heal" comes from two decisions together, both compliant with the specs of their time: a design gap.

```text
（来源未知）releases/<id>/runtime/package.json 变成非法 JSON
  → probe：bin/forge 存在 + current.json 版本兼容 → 判为已安装（不读 release 内容）
  → serve --daemon：Node 判断入口格式时读到非法 package.json，Server CLI 未执行即 exit 1
  → 通用“连接失败” → 重试回到同一路径                     ① 没有“已安装但不可执行”的出口
  → 即使同版本重装：promote 发现目标已存在且整树 hash 偏离记录
  → Existing immutable release conflict                      ② 本地损坏被当成身份冲突
```

- 1. The Desktop connection flow (probe → ensureDaemon in `sourceServerConnectionManager.ts`) only installs when "not installed / version incompatible";
  the UI has no same-version reinstall entry, and the device card's "update" only appears when an update is available or required.
- 2. `immutableRelease.ts`'s `assertExistingReleaseMatches` has only two outcomes, reuse and conflict; the old R2 spec required "content mismatch must fail",
  and `releaseInstaller.test.ts` and `componentCache.test.ts` assert exactly that.
- It only wedges when "Desktop version = corrupted release version": upgrading to a different version has a different releaseId, so no conflict (verified: after 3.16.2 corrupted, installing 3.16.3 recovered).

Evidence (container debian:13-slim amd64, official 3.16.2 linux-x64 package sha256 `947eb91d…`, remote commands taken verbatim from v3.16.2):
With `package.json` empty / truncated / all NUL, `serve --daemon` output matches the ticket verbatim; reinstalling the same archive (with or without `--force`)
returns `Existing immutable release conflict … identity mismatch`; only deleting `releases/<id>` and reinstalling recovers.
Node only reads the nearest `package.json` when the entry file exists, so what is corrupted is the release's own `runtime/package.json`.

## Corruption source (unknown)

The product itself is ruled out: in v3.16.2 only build-time `stage.ts` writes that file; after kill -9 on the install process at 8 moments between 0.5-8 seconds, the release
is either absent or complete; concurrent installs are rejected by `update.lock`; 15 seconds of normal running changes no release files. Remaining candidates: host crash / power loss
(server-cli never fsyncs, an unproven inference), external writes, storage failure. Needed on-site material: `stat`/`xxd` of that file, a file-by-file release vs archive
comparison (one file bad or a batch), filesystem type, reboot history, and install time.

## Decision and fix (2026-10-24)

- Server side: a corrupted copy of the same identity is replaced wholesale when installing the same archive; a missing record or different identity still conflicts. Spec at
  [R2 immutable promote](../../architecture/r2-server-cli-and-daemon.md)。
- Desktop side: provide "重新安装远端服务" (reinstall remote service) per prototype option C: permanent under the device card's "更多" (more), and offered in place on the device card error bar and the connection wizard failure page when connection fails.
  It reuses the update chain with no new Host interface. Spec at [RDRI-01](../../architecture/remote-device-connection-ux-spec.md#重新安装远端服务rdri-012026-10-24).
- No auto-repair, no integrity check in probe, and no fsync added for an unproven corruption source.

## Verification (2026-10-24)

- Server side: `releaseInstaller.test.ts` and `componentCache.test.ts` cover repair of the four corruptions (empty / truncated / NUL / tampered), plus still-conflicting on a missing record
  or different identity; 5 cases failed before the fix and pass after.
- UI: `packages/ui/test/sourceServerReinstallEntry.test.ts` covers availability rules, confirmation copy, menu position, and the error bar and wizard buttons.
- E2E (pending, awaiting manual review): `conversation-session-r3-reinstall-damaged-release.test.ts` (R3A-BLD-12), local Docker
  runner, macOS → Linux arm64, run `local-docker-20261024053234-87ead8` PASS. After corruption, `serve --daemon` reproduces
  `ERR_INVALID_PACKAGE_CONFIG`; the device card error bar and the wizard failure page opened from the conversation banner "重新连接" (reconnect) each reinstalled once, with releaseId unchanged,
  `package.json` restored, no hidden leftovers in `releases/`, and the device back to connected. Light/dark theme screenshots are in the same artifact directory.
- Not verified: actual reinstall on Windows / WSL / Docker targets; x64 remotes; phone is not involved.
