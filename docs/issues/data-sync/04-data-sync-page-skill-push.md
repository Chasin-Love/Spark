# 04: Tracer: data sync page and skill push

Status: done

**Parent:** [数据同步：把本机配置推送到远端设备 (data sync: pushing local config to remote devices)](../../remote/data-sync.md)

**What to build:**

1. The desktop user sees online SSH, WSL and Docker devices in「设置 → 数据与统计 → 数据同步」, each showing its last sync status (not yet synced / synced at some time / last sync failed).
2. Clicking「同步」opens that device's data-sync dialog. The left column only has「概览」and「技能」; other categories join in their own tickets; sessions and memory never appear, and there is no push / pull segmented control.
3. The overview's skill row shows local count, remote count and「N 项变更 / 已一致」, with a tri-state category checkbox and「推送全部」.
4. The skill category lists local skills by state; the user checks and pushes them to the remote, supporting create and update. Push results write back to the device sync state, and the device row updates right away.

This is the first path crossing state storage, services, Renderer and E2E. Later categories all plug into the sync service shape and Renderer adapter layer this ticket establishes.

**Blocked by:** [01: config.json 写入加固 (config.json write hardening)](01-harden-user-config-writers.md), [03: 本机 Docker 远端 E2E runner](03-local-docker-remote-e2e-runner.md)

```text
Settings → data sync → device row [同步]
  └─ dialog: overview (skill row) / skills
       list ×2 → contentHashes (only items present on both ends with the same signature) → compare
       → check → export → checkWriteAccess → import(createOnly | overwrite, expectedTargetHash)
       → write device sync state → refresh remote skill list → re-compare
```

## Acceptance criteria

- [x] 「数据同步」is the first item of the「数据与统计」group. Web and phone do not show it, and direct access redirects the same way as the「远程设备」page.
- [x] Devices come from the local Source Server management snapshot; this ticket only shows online devices (offline, connecting, failed and other states belong to 05, since released by 05). The device row shows a status dot, name, transport, target address and last sync state.
- [x] The dialog follows the design draft: migration-wizard shell, left category navigation, device row under the title, fixed bottom action bar; on narrow windows categories become top horizontal scrolling tabs.
- [x] The remote side uses that device's source-settings attachment, never opening a workspace tab and never creating a Host, connection or Agent.
- [x] The skill service implements `list`, `contentHashes`, `checkWriteAccess`, `export`, `import` in the spec's uniform shape (each item specifying `createOnly` or `overwrite`, with `expectedTargetHash`). The Renderer adapter layer dispatches by category. The old "list remote state" API is kept for the old dialog for now, deleted in 14 (already deleted by 14).
- [x] Comparison is a Renderer pure function: the skill alignment key is the normalized name; versions only come from store install metadata, compared only when both ends have them. Row states, copy, ordering and default checks follow the spec's state table; yellow「差异」items can be checked manually; items over the size cap, with symlinks inside the directory, with a symlink target or under `~/.agents` show as not syncable, with the reason written.
- [x] All 5 performance measures implemented: hashes computed only for items on both ends; file count + byte pre-check first; over-cap items not computed; both ends in parallel, overview loading row by row; in-dialog caching, recomputing only affected items after a push.
- [x] Updates first extract to a same-disk temp directory, rename the original directory as backup, then swap in the new one; on success the backup is deleted, on failure it is restored. When the target changed after the list loaded, conflict is returned with「远端已变化，请刷新后重试」, nothing written.
- [x] Enabled state: created items carry the source's enabled state, with path keys converted to target-side paths; updated items keep the target side's enabled state.
- [x] Overview category checkboxes are tri-state; checking selects every checkable item, synced both ways with the category page.「推送全部」only runs categories with checked items, the button cycling through push all, all syncing..., all synced.
- [x] The category footer shows「将同步 N 项」or「未选择任何内容」;「取消选择」and「推送技能」enable or disable by state; during push it shows「同步中…」, after completion「再次同步」. On partial failure, failed items show reasons inline, and the footer totals the failures.
- [x] Closing the dialog during a push is banned, and the dialog has no global cancel. After the device disconnects the dialog shows offline and disables actions, dropping stale-generation late results; the list reloads when the device comes back online.
- [x] At each push's end, the local Host writes `lastSyncAt` and `lastResult` (success / partial / failed) by sourceServerId. This state is not written to `setting.json` and does not change the Source device record schema; the device row reads only from here.
- [x] After a push, the remote skill list refreshes, and draft sessions are invalidated per existing logic.
- [x] Chinese and English copy uses the `remoteSync.*` namespace; following `DESIGN.md`, labels read clearly in light and dark themes.
- [x] Tests added before code changes; related specs updated with the implementation.

## Verification

- Seam ① (service pair, two temp HOMEs): alignment and comparison results, version comparison, pre-check, over-cap / symlink / compatible directory judgment, create and update, failure restore, `expectedTargetHash` conflict, enabled-state rules.
- Seam ② (dialog, injected fake services): row states and ordering, default checks, manually checking diff items, overview tri-state and push-all, partial failure display, close banned during push with no global cancel, offline disabling, device sync state writes, sessions / memory / segmented control absent.
- Seam ③ (desktop E2E, run with 03's local Docker remote runner): settings → data sync → device → push skills, asserting the actual write inside the container's `~/.spark/skills` with docker exec; different content already on the remote is not overwritten by default, only after a manual check. Register the case ID per the E2E workflow, updating the case catalog and coverage matrix.
