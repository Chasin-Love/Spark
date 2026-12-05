# 07 - Closeout: Remove the V1 Contract and Old Docker Build Chains, Align Docs and Acceptance

**What to build:** After both ends have only V2 left, do the contract phase: remove the V1 relay contract and QR `hash`/`t` support from shared, remove the three old Docker build chains `/remote`, `/remote/v3`, `/remote/v4` and references to migrated-away infrastructure, close out the architecture docs and static deployment docs to final behavior, mark superseded old designs, and run the full real-device acceptance matrix in the test environment. When done, the repo has no V1 code path left,也没有能把 V2 页面误发到旧单一部署的脚本。

**Blocked by:** 03、04、05、06

**Status:** in-progress

**Parent:** [Web remote over Relay V2: phone connects to desktop after login](./01-relay-v2-login-pairing.md)

## Acceptance Criteria

- [x] shared removes V1 relay message types, V1 parse branches, proof test vectors, QR `hash`/`t` build and parse support, and V1 heartbeat constants; no references remain in either end or in tests.
- [ ] Remove the Dockerfiles, nginx configs, build/push/verify scripts and package.json commands of `/remote`, `/remote/v3`, `/remote/v4`; helper scripts used only by these Docker chains are removed too, those reused by the OSS pipeline or `/remote/__test__` are kept. The `/remote/__test__` chain and OSS pipeline stay usable.
- [x] Remove references in scripts and docs to the old infrastructure repository, its path environment variables and old Deployment files.
- [x] Docs closeout: the architecture doc removes the V1 and Docker deployment sections, the "static deployment" section now only describes the OSS multi-version chain and notes the old Docker deployment is frozen at the last V1 image; `remote-v4-static-deployment.md` removes its Docker/Jenkins sections in sync; `docs/superpowers/specs/2026-04-28-web-remote-login-design.md` is marked at the top as superseded by this spec; `relay-v2-pairing.md` 补已知限制（旧链接连新桌面停在等待页、离线设备无 `meta`、`KICKED` 语义折中）与外部依赖表。
- [ ] Run the full real-device acceptance matrix in the test environment and record it in `relay-v2-pairing.md`: first login by QR scan, already-logged-in direct connect, codeless device selection, account mismatch and account switching, takeover by another phone (this phone stops reconnecting and shows a notice), phone disconnect after desktop logout and recovery after login, automatic recovery from `KICKED` caused by relay rotation.
- [ ] All doc links, commands and reference consistency checks pass; `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests and `pnpm verify:pre-push` pass.

## Implementation Log (2026-09-19)

- V1 relay types, proof vectors, QR overloads and heartbeat constants are removed. QR parsing defaults to V2 and rejects old credential params; the shared payload serializer's default timestamp is settled to Unix seconds.
- The three old single-directory Docker build/push/verify entries and their npm commands are removed. OSS tooling is kept; the standalone test release script now only builds and pushes images, and the old infrastructure repo update/MR logic is deleted.
- Actually building the test Dockerfile found missing patches; the patches, provider, public and Git install tooling were added and regression passed. A rebuild failed auth on the private CUA Git dependency, Docker smoke is not done, so full usability cannot be checked off.
- The architecture, static deployment and login docs are aligned to final behavior; historical deployment steps are archived and linked to the current entry. The real-device matrix and external dependencies are in [Relay V2](../../web-remote-control/relay-v2-pairing.md#测试环境真机验收矩阵07); all real-device scenarios are still pending.
- Full verification results are in the same document's 07 verification record. Not all required verification is done, so it stays `in-progress`; per repo rules, working-tree changes are kept and not auto-committed.
