# Provider branch merged into staging: 2026-09-12

## Goal and boundaries

- Current branch `provider-stabilization-20260911`, at `2fece1a06e` before the merge; pinned source `origin/staging` at `75021ca5b5` (8 new commits).
- A normal merge keeps both histories, without remaking source commits or using whole-file ours/theirs; no app or production Provider config is published.
- Todo133/141 stay Draft; request safety checks, account sync, database migrations, running models and the phone restore protocol are not touched in passing.

## Source rulings and two-way review

| Source | Behavior and handling | Intersection with this branch and conclusion |
| --- | --- | --- |
| `6de4b30fa6` | Crash archive parses Crashpad annotations and a V8 OOM summary; kept in full | main diagnostic boundary, changes no Provider or session state |
| `1a01204a8b` | Diff/code highlighting unified on the WASM engine; kept in full | the four worker and main-thread entries are consistent, model editor untouched |
| `c8b578f771` | A notice pops every time the attachment count is exceeded; kept in full | shares the Composer with share default selection, but attachment scope and model/mode drafts are independent of each other |
| `ff0f3a5274` | The macOS dev package keeps relative symlinks and upgrades the cache fingerprint; kept in full | does not change release packages, model config or data directories |
| `df72056924` | Official MCP credential validity logs dedup by hourly bucket; kept in full | affects diagnostics only, changes no auth/entitlement judgment or model request safety checks |
| `75021ca5b5`, `eb71ba51c2`, `6121d8ba48` | source merge commits; real history kept | file differences follow the feature groups above, nothing re-ported |

No explicit conflicts, no same-file changes on both sides; the source's 20 files are kept as-is in the candidate. Reverse check: this branch's Header/safety checks, model editor, Start visual mark, reasoning empty draft, first-share default selection and idle directory changes are all kept. The `SessionPane`/`ConversationComposer` config-submit and share context_refs chains were not rewritten by this merge.

## MR impact supplement (impact-only)

- Reverse-looked-up the branch's full diff by feature-graph `codeSeeds` and read one-hop edges: hit model capability, Provider settings, share continuation, and the model IO/historical-reasoning nodes in the same runner file.
- must-inspect: settings page → edit draft → Personal config; share result → standalone Composer draft → existing Submission; Builtin → Registry → idle View; execution-environment Header → Model Adapter → request safety check.
- should-inspect: the shared model selector, Registry's execution validation, and shared model exits like title/connection tests. Runtime inheritance, historical messages, queues and Tickets gain no alternative paths.
- owner/placement: edits are staged as UI drafts and saving still lands in Personal; a share only initializes the recipient's independent draft and sending commits; capabilities and models are still published by the Registry. Phone shared-host and desktop continuous/replayable delivery semantics are unchanged.
- A file hit is not a business dependency: the runner only passes in defaultHeaders, so no claim of changing historical reasoning restore / Model IO is made from it.
- Reconciliation delta: the AGENTS visualization rules and Todo133/141 drafts are docs-only; the other diffs are the above features' companion specs, i18n, unit tests/browser fixtures. staging's diagnostics/Diff/attachment/packaging/MCP logging are kept items of this integration and form no extra MR-vs-staging difference.
- This environment has no Codegraph, so no automatic callers/impact query was run; real graph seeds, one-hop relations, precise call reading and tests were used instead, not passed off as an automatic full scan.
- Graph drift: the old ContextChip nodes/edges and some old provider field descriptions still need separate maintenance; this branch already updated the share surface's real seeds in Todo139. This merge does not expand to fixing the whole graph.

## Verification

- Merge-candidate targeted unit tests: 12 files, 126 passed, covering all source unit tests plus Composer draft/submit/share refs, idle directories and MCS.
- `pnpm typecheck`: passed.
- `pnpm lint`: passed, 42 pre-existing warnings, 0 errors.
- `pnpm architecture:check --changed`: 0 violations before and after the merge; `git diff --check` passed.
- Logs: `/tmp/staging-merge-20260912-{unit,typecheck,lint}.log`.
- Existing feature verification reuses the actual evidence of Todo134/135/137/138 and `todos-136-139-140-review-20260912.md`; historical runs are not written up as rerun this round.
- This round did not run native Electron, real macOS/SSH/phone or live model requests. Todo139's public share → native SessionPane → first RPC joint acceptance is still pending; the existing ox-alpha value-domain test baseline failure is neither expanded nor written as all-green.

## Delivery

Per the user's request, this real merge was committed, pushed with the zcode-mr workflow, and an MR to staging was created; the MR is not auto-merged and no real user config is modified.

## Push-gate findings and test closure

- The mandatory pre-push full unit run showed two failures. The ox-alpha Responses test still requires a single disabled, conflicting with this branch's Todo138-decided generic two tiers; only the assertions were aligned, plus a verification that enabled maps to high, without changing the config.
- The Memory in-place overwrite case reproduces reliably on this filesystem: adjacent writes with the same inode and same length may keep the same timestamp, and the fixture did not guarantee an observable file version change. The test sets the initial mtime to a fixed old value before reading starts, then lets the in-place write update it naturally; it still verifies real IO and the service rejection, without sleep and without mocking the final error.
- The Memory test and production implementation are identical to origin/staging. This change only makes the test precondition deterministic; the existing design limitation that a same-identity/length/timestamp content change may not be detectable via stat still exists, is not claimed fixed, and is not expanded into a body hash or lock mechanism.
