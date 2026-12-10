# Provider Settings local branch merge (2026-09-12)

## Scope and ruling

- Current branch baseline: `5bf148568d`; source `provider-settings-todos` pinned at `d3b8b937b1`.
- The source's three independent commits were not found in any existing remote ref. The original branch is in use by another worktree and stays as-is; the tidied `provider-settings-todos-renumbered` copy gets a real merge, without rewriting the shared staging history.
- Source Todo133 → Todo137 (Start Plan GLM-5.3 hidden vision badge), Todo134 → Todo138 (empty model draft and reasoning fallback). Synced file names, titles, indexes, cross-references and test descriptions; the current branch's original Todo133-136 are unchanged.
- The three tidied commits are `6f8505bf81`, `ee416e47ef`, `2c86f975a8`; corresponding to source `1a6a9dcc76`, `284d6a2ba0`, `d3b8b937b1`. Commit titles carry the new numbers, and the Source-Commit trailer keeps source tracking; the only differences before and after tidying are the numbers and their references.
- Normally keeps the source's Composer recent mode fix already merged into staging: the Renderer only holds the draft and the preference for recently accepted input, without changing the CLI queue, model selection persistence authority, or the desktop continuous / phone replayable boundary.

## Merge intersection

- Index conflict: keep 135, 136, 137 and 138 together, and correct 135's stale pending-implementation state along the way.
- Built-in: both sides went from 22 to 23 with different configs. The merge result must go to 24; keep both plain-API Turbo default disables, plus the Model-wide disabled/enabled and API enabled → high mapping. No schema or data migration, and no live config is published.
- Model editor: keep the current branch's compact / advanced layout, hidden fields and personal override mechanism, while adopting the source's no-prefill of the reasoning level for empty IDs. Re-review the shared draft entry and the auto-merged browser fixtures / cases.
- Header fixes stay; Todo136 is still unimplemented, and this round does not expand the signing scope in passing.

## Verification

- 284 items passed across the 12 merge-related UI / Provider / desktop helper unit test files; 66 items passed in the Adapter new-model wire and Header merge tests, 350 in total. Logs: `/tmp/provider-settings-merge-tests.log`, `/tmp/provider-settings-merge-wire.log`.
- The full settings page browser batch of 24 items passed: 390/Chinese/light and 1200/English/dark, covering the Start vision badge, empty-ID level, restore / cancel, advanced collapse, hidden field saving and personal overrides. Reused the isolated transport and local Chromium runtime, with no real user data or model requests; log `/tmp/provider-settings-merge-browser.log`.
- Root `pnpm typecheck` and desktop `typecheck:e2e` passed; `pnpm lint` 0 errors, 42 existing warnings; architecture check 0 violations. Logs are `/tmp/provider-settings-merge-{types,e2e-types,lint,architecture}.log`.
- The Composer recent mode pending E2E fixture validates but was not promoted; this round did not run full Electron / phone shared-host / Pro joint real-device tests. Behavior-level unit tests cover post-acceptance preference, rejected / late ACK, and history and workspace isolation, but native multi-end acceptance cannot be claimed from that.
- Per-file normalized comparisons before and after the three tidy commits passed: identical content except numbers and references; the source staging commits keep their original history. No unresolved conflicts, stale duplicate-number links or leftover production imports of deleted modules.
- Two-way review: the source's Start vision badge, empty draft, API mapping and Composer recent are all kept; the current branch's Header assembly, Turbo disable, edit layout and hidden-field boundaries are all kept. The only extra product file change is the merged config revision going to 24; Todo136 not implemented.
- State ownership stays with the existing UI Draft / Recent and Provider config resolution chains; no new sync, queue or cross-layer interface. The merge adds about 1,320 lines and deletes 296 lines relative to the current baseline (docs and tests included); the tidy copy is only a mechanical renumbering. No unrelated existing issues fixed in passing, and no automatic push.
