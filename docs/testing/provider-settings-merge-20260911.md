# Provider stabilization branch merge record (2026-09-11)

## Scope

- The user asked to rename the current branch and merge in `codex/provider-settings-todos`.
- Original branch: `codex/provider-schema-refinement-20260910`, baseline `cd81a0fc08`.
- New branch: `codex/provider-stabilization-20260911`; tracking of the old remote branch was removed to avoid accidentally pushing the old branch later. The new branch has not been pushed yet.
- Merged in the local target branch pinned at commit `9469388004`; after fetch there was no same-named remote branch, and the target lives in another worktree, whose worktree and branch were not modified.
- Unique commits on each side: 14 / 77. The target contains staging updates through `7a01923f58`, not just Todo docs.
- A normal two-parent merge with no explicit conflicts; no whole-file ours/theirs, and no redoing independent upstream features.

## Overlap review

- The auto-merge overlap was `model-execution.ts` and the Chinese/English locale files.
- Request security validation: kept this branch's manual-Key security-validation admission for the two official plan URLs, while adopting the target branch's security-validation observation, feature-gate logging, and attempt observation chain. The official URL rules still go through the original security validation and are not pre-empted by the access-mode unvalidated observation branch.
- API Key entry: kept the single `apiKeyManagementUrl`; the team-specific field and dual-button copy were not restored. The old field survives only in test assertions that reject it.
- Settings layout: kept the target branch's full-page scrolling and feedback-positioning changes; the deleted ScrollEdgeShadowViewport was not restored. This branch's card and API Key entry changes were kept.
- All Todos from both sides were kept file-intact; none were auto-overwritten by number or treated as already implemented.

## Verification

- Root `pnpm typecheck`: passed.
- Adapter `pnpm typecheck`: first failed because the Contracts old dist lacked the new security-validation observation types; passed after rebuilding current Contracts, with no source patching.
- `pnpm lint`: 0 errors, 41 warnings; the merge was not used as an excuse to expand fixes into unrelated warnings.
- `pnpm architecture:check --changed`: passed both before and after the merge, 0 new violations.
- Root Provider / template / security-validation shared code / link and layout targeted tests: 7 files, 87 cases passed.
- The Agent standalone test entry's manual-coding-plan-signing: 18 cases passed; it cannot be replaced by the root test command, since that directory is not covered by the root config.
- Model-row editing, template selection, and API Key link component tests: 3 files, 55 cases passed (the link tests overlap with the previous batch and are not counted into an independent case total).
- No Pro/Air real-device, mobile remote-control, or full-product E2E was run; this merge check is not equivalent to full acceptance of the related Todos.
- `git diff --cached --check` flagged trailing blank lines at the end of two Document Skills files and three trailing-space spots in the decision template already present on the target branch; this content comes from the pinned target, so the merge did not separately modify upstream plugin content for it.

## Retained items

At merge time Todo115-Todo122 were duplicated on both sides. Per the user's request the original branch's numbers were kept, and the merged-in branch's eight items were renumbered to Todo125-Todo132; file names, titles, directory entries, and cross-references were updated in sync:

| Merged-in original no. | Current no. | Topic |
| --- | --- | --- |
| Todo115 | Todo125 | Question-mark explainer and finalized copy on the model settings page |
| Todo116 | Todo126 | GLM-5.3-Flash PDF and Coding Plan API Turbo default config |
| Todo117 | Todo127 | Built-in config online publishing and update-chain fix |
| Todo118 | Todo128 | Provider startup contract and idle eligibility refresh fix |
| Todo119 | Todo129 | Provider telemetry adaptation and Team plan recognition fix |
| Todo120 | Todo130 | Smart-config toggle and manual-config field boundary correction |
| Todo121 | Todo131 | Smart-config placement and "Restore" button on the model settings page |
| Todo122 | Todo132 | Model-option background feedback and provider-name editing fix |

The original branch's Todo115-Todo124 are unchanged. This only tidied document identity; it did not change requirements or implementation status. Existing case-tracking IDs in the docs such as M120 / R121 / T119 stay stable and were not renumbered with the Todos.

This record does not commit to fixing the already-recorded Provider, migration, Subagent, capacity, or connection test issues, nor to implementing the new todos added on the target branch.
