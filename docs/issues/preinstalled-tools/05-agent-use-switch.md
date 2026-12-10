# 05: Per-tool "Agent uses preinstalled version" switch

Status: done

## Parent

[预装工具 (preinstalled tools)](../../preinstalled-tools/README.md)

## What to build

The user can turn off "Agent uses preinstalled version" on each card. Once off, the Agent's next command uses the program already on this computer instead; turning it back on restores the preinstalled one. The switch does not affect download or delete.

- **Settings**:
  - New `preinstalledToolsAgentDisabled`, holding the list of disabled `toolId`s; the setting absent means all enabled.
  - Runtime validation before writing. Written only by the preinstall process, through the existing settings write queue.
- **Commands and state**:
  - New commands `set-agent-enabled {toolId, enabled}` and `sync-entries {toolId}`; each tool gains `agentEnabled` and an independent `entryOutOfSync`, without reusing the preparation error `error`.
  - After the settings save succeeds, update the single switch value immediately, then change the entries and push state; entry IO failure does not roll back the settings or keep another copy of the old switch. On save failure, keep the original value and show a retry prompt inside the card, no Toast.
- **Entries**:
  - When alignment succeeds, an entry exists only while "the install record is valid and the switch is on"; a temporary divergence from entry IO failure is marked by `entryOutOfSync`.
  - Switch off: delete all of the tool's entries. Switch on: write the entries back if a valid record exists.
  - When initialization rebuilds entries, the switch decides the same way.
- **Card**:
  - Add the switch with description text "关闭后，Agent 使用这台电脑上已有的 {name}。" (once off, the Agent uses the {name} already on this computer), in both Chinese and English.
  - Deleting a tool does not change the switch.
  - While entries are out of sync, keep the prompt "开关已保存，但尚未生效，请重试。" (switch saved but not yet in effect, please retry) plus an independent "重试" (retry) button, without replacing the original action buttons; neither language uses the term "入口" (entry).
- **Unified alignment and recovery**: publish, switch, initialization, and retry all use the same function that aligns a tool to the source of truth, setting/clearing the flag uniformly. `sync-entries` only rebuilds entries: no downloads, no settings changes, no timed retry. If removing entries during delete fails, abort and keep the record/directory, showing the same prompt. Logs record the tool, failure direction, and IO reason; leave a Chinese comment at the fix point explaining why the old cache could revive a disabled entry.
- When integrating 03 and 04, keep their finished success paths and ordering; the failure semantics above are explicitly authorized this time. If any other existing behavior must change, record it in this ticket first, then ask the user to confirm.

## Acceptance criteria

- [x] After disabling a tool, the same session's next command runs `command -v <entry name>` and the result is the system program or not found, matching the actual invocation; other tools are unaffected; re-enabling restores it (PT-14).
- [x] In Agent-launched MCP stdio services and hooks, entries appear and disappear with the switch (PT-23).
- [x] After disabling LibreOffice, the unified entry uses the system version and outputs "未就绪或已关闭" (not ready or disabled) (LO-06).
- [x] The switch keeps its state across restarts; on settings save failure, the switch keeps its original value and prompts retry.
- [x] Turning the switch off cancels no download and deletes no resources; deleting a tool does not change the switch.
- [x] Turning the switch off with bin read-only: the settings save, the snapshot holds the saved value, and the card shows the not-in-effect prompt; after restoring permissions and clicking the independent retry, entries match the switch and the prompt clears. Permissions restored after the test.
- [x] After entry IO failure while off, a later publish or upgrade cannot write the entries back; rebuilds may only use the saved preference.
- [x] `sync-entries` sends no download requests and changes no settings; when entry removal fails during delete, the record and directory are kept.
- [x] A controls candidate or a new candidate covers the interactions above, replays green, and stays pending review.

## Blocked by

- [03 — 多工具契约、串行准备与按工具删除 (multi-tool contract, serial preparation, and per-tool delete)](03-multi-tool-contract-and-queue.md)

## Verification

- Root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, plus affected engineering tests; settings schema changes checked per the existing settings validation rules.
- CLI: tests for entry visibility in the MCP stdio environment.
- Desktop E2E candidates replay on local macOS arm64 and are not promoted.

## Comments

- Integrating 03/04: initialization now removes entries per tool, cleans old versions, and rebuilds from saved facts, avoiding the shared `bin/` wholesale delete turning one tool's IO failure into every tool's preparation failure. A failed entry removal keeps that tool's version; a failed orphan-entry cleanup does not reclaim directories moved out of the catalog. Post-success results and occupancy check rules are unchanged. This item follows the confirmed entry-failure contract.

- Implementation commit: `880fd41c4253a9d94dcdc038d6a54012e825dccc` (`feat(preinstall): add per-tool agent switches`). The saved disabled list is the single switch fact; the snapshot and all-entry alignment read it directly. Entry failure keeps resources/settings, and the independent prompt and retry are in place.
- Root checks passed: `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations). Engineering `pnpm test:engineering scripts/preinstalled-tools/catalog.test.ts packages/desktop/test/preinstalledToolsFaultServer.test.ts packages/desktop/test/tsupChunkIsolation.test.ts` 35/35; the new command/state contracts failed first, then passed. Changed-file format check, fixture check, and E2E typecheck passed.
- CLI checks passed: `pnpm --dir apps/spark-cli typecheck` (33 tasks), `pnpm --dir apps/spark-cli lint` (0 errors, 71 warnings, 9 verbatim upstream line-count diagnostics); adapters `preinstalled-tools`, `libreoffice-entry`, `document-python-entry`, `mcp-network` total 19/19, bootstrap `preinstalled-tool-environment` 1/1. The latter uses a real long-lived MCP stdio service and Hook runner, covering entry add/remove/restore and explicit PATH override.
- macOS arm64 desktop candidates passed and stay pending: agent-switch run `desktop-e2e-20261029155305152-p10314-bab690ee4c564f64` (1/1); upgrade/startup passed in the batched `desktop-e2e-20261029155427965-p14336-a7c62b11fcf0d620` (2 items); targeted delete `desktop-e2e-20261029155824788-p30195-a467f57c681204b6` (1/1). Chinese/English, light/dark themes, 760x640, and keyboard interaction passed; all four not-in-effect prompt screenshots were reviewed one by one.
- Failure evidence kept: the old code's real read-only bin diagnostic `desktop-e2e-20261029091906812-p69079-6b1ba6d3c387317a` proves the old owner value revives entries after false is saved. The new candidate's first round `desktop-e2e-20261029155004204-p96287-746b42e38f9cb5ff` was polluted when a visual switch wrote language/window settings and disturbed the whole-settings comparison; after separating the visual step, a strict whole-file comparison confirms retry leaves everything unchanged. The batched delete failure came from a deprecated usage-flag assumption; the candidate was corrected per the 03 spec without changing the product. The last two targeted replays reused the same App/CLI build, and product logic is unchanged before and after the correction.
- Not verified: Windows/Linux native entries and permission/occupancy differences, execution on other architectures, and the real five-tool resource end-to-end chain; these are handled by the corresponding scopes of 12/13. This ticket published no catalog, push, MR, or remote Issue, and promoted no E2E.

- 2026-10-30 review correction (`2f93d5836ff`): the engineering catalog test drops the App command, state projection, settings persistence, and host resource selection assertions, keeping only the resource schema gate actually used by build/publish (7 passed). The historical test counts and run records above stay as written; those deleted assertions no longer count as current engineering coverage. The switch, save failure, and entry retry still rely on the existing `conversation-session-preinstalled-tools-agent-switch` pending candidate as evidence; empty catalog and platform-missing resources are still verified by the existing pending candidates. This round did not rerun desktop E2E and promoted no candidate.
