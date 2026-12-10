# Provider this-round 19-item execution ledger

> 2026-09-11 the user authorized entering Goal execution, item-by-item review, and finally pushing the current branch. Baseline `1bc2e9bc42`, branch `provider-stabilization-20260911`; the workspace is a separate worktree.

## Goal, scope, and execution conventions

Fully execute Todo113 round two plus Todo115-132 (19 items), using each Todo's latest decision as the spec; revoked behavior must not be restored from old comments. The original "landed only / not authorized to implement" stays as history; this round is uniformly authorized. 120 still centers on signature-equivalence acceptance; if a change looks needed, give evidence first instead of redoing the signature system under this pretext.

- Spec and failing tests first, then implement. Check every requirement, upstream/downstream, the Provider/Selection abstraction, and data boundaries item by item, recording evidence before moving on; shared code intersections may be implemented and reviewed in the same group, and shared builds, typechecks, lint, and E2E run batched.
- Single-point environment / test-prerequisite problems are recorded and other independent items done instead. Big regressions are not rerun without new proof value; merge/this-round regressions, existing product problems, and stale tests are distinguished, and unrelated problems are not fixed opportunistically.
- New product decisions, significantly enlarged architecture, real user data, or new permission needs only suspend the related item; the rest continue. Unresolved key requirements must never be written as done, and handing off to the old under-tested Todo102 cannot bypass this round's acceptance.
- Built-in accounts cannot be disabled; manual Key instances created from templates can be enabled/disabled; eligibility is still judged from shared facts. On the telemetry side, best-effort restore the old counting; reports and actual identity are untouched.
- Old fields and content are kept; rollback or re-upgrade may lose the model selection but content stays readable and must not break on missing new fields. The first migration never overwrites already-migrated personal intent; the 0020 checksum is unchanged.
- One config source of truth, one official execution chain; a bound Model is frozen, with no ghost-writing of drafts/history and no sneaky model swaps. Desktop continuous, phone replayable/shared-host, and workspace identity isolation are kept.
- After the final overall intersection re-review, key regressions, and commits, push the current branch; no automatic production config push, no automatic MR creation, no pushing other workers' branches.

## Batches and status

**Final summary (superseding the "pending whole-batch acceptance" notes in the table below): all 19 items are implemented or their existing implementations verified, each re-reviewed; whole-batch local tests, builds, and the intersection re-review are complete. On 2026-09-12 Pro added real Electron cold recovery, settings save/restore, and Chinese display verification; remaining acceptance like phone / SSH stays honestly open, and full-platform acceptance cannot be declared.** Delivery details, commit mapping, and limits are in [final review](./provider-stabilization-20260911-final-review.md).The table below keeps each item's local evidence and never rewrites an environment blockage as a product pass.

| Todo | Topic                             | Implementation / verification / review                                                        |
| ---- | --------------------------------- | --------------------------------------------------------------------------------------------- |
| 118  | first-migration manual Provider enable/disable | implementation, tests, and joint review with 117 passed; whole-batch final acceptance pending |
| 121  | restore Session thinking level    | implementation, formal migration/Reader tests, and local review passed; whole-batch final acceptance pending |
| 117  | account domain, plan selection, cancel account disabling | implementation, 503 batched unit tests, 4 browser cases, and review passed; real multi-end chain untested |
| 115  | Provider title bar and hot zone   | implementation, 109 batched unit tests, 6 browser cases, and local review passed; final whole-batch acceptance pending |
| 132  | name-confirm save and option background | implementation, batched unit/browser tests, and screenshot re-review passed; final whole-batch acceptance pending |
| 119  | connection-test green and naming  | implementation, unit/browser tests, and local review passed; whole-batch acceptance pending |
| 124  | disabled test entry and hint      | implementation, unit/browser tests, and local review passed; whole-batch acceptance pending |
| 116  | single-Key URL full acceptance    | full-chain re-review, 49 unit tests, batched browser, and Pro native open passed; real phone login console untested |
| 130  | manual field contract             | implementation, 498 batched unit tests, real Repository round-trip, 2 browser cases, and local review passed; final whole-batch acceptance pending |
| 131  | smart position and recovery       | implementation, atomic recovery / stale-request invalidation browser tests, unit tests, and local review passed; Electron file-interaction final batched acceptance pending |
| 125  | question-mark explainer           | 9 finalized implementations, dual-size help interaction/geometry, and local review passed; Linux CJK glyph acceptance limit retained |
| 126  | GLM vision badge, Flash PDF, Turbo default | implementation, 96 unit tests, 2 dual-entry browser cases, and local review passed; not released to production |
| 113  | round-two catalog and smart config | research, verified catalog/rules/SDK implementation, and local review passed; final batched acceptance in progress, unconfirmed supply limits retained |
| 128  | lifecycle and idle eligibility    | implementation, 80 targeted tests / 1 real-Hook browser case, and local review passed; Air real-Team acceptance pending whole-batch completion |
| 127  | Built-in online publish chain     | download/Account/lifecycle, Pro settings refresh → new request full chain, macOS HTTP/dual-process, and final revision22 integrity passed; phone / SSH and production publish limits retained |
| 129  | Team classification and legacy telemetry IDs | implementation, 229 batched unit tests / real homepage component browser tests, and local review passed; real ends pending final batching |
| 122  | Subagent error details            | implementation, 84 Core tests, 2 detail/copy browser cases, and local review passed; the unlocated startup root cause is not included |
| 123  | history capacity query            | implementation and re-review passed; 12 new tests, whole-batch gates, and Pro Electron CW01-CW06 passed; 5 baseline-equal failures recorded separately |
| 120  | official URL signature-equivalence acceptance | 32 paired / 147 batched tests and review passed; both official vendors with two entries each, real Sig/200/text; Air remote standalone-package limit retained |

## Verification and limits

Start-of-work freshness passed; no upstream tracking branch (the final push sets upstream). Initial architecture check: 0 violations. Services is an unmanaged module with no generated direct-dependency contract; the first item keeps the existing migration entry and adds no cross-layer dependency.

No product changes existed at start; each later group appends its failing tests, post-fix results, review conclusions, and commits below. Credentials are never written into docs, printed, or committed; real user files are untouched. Other workspaces are untouched.

## Todo118 first migration (implementation batch)

- First extend the real old-file → import → Repository → Resolver → save-then-reopen cases, verifying outer false/true conflicts with zcode.enabled, extension false, and absent separately. Before the fix, explicit enable/disable was lost under the new rules (3 discriminating failures); also corrected the test's erroneous access to the nonexistent ResolvedProvider.executable — execution eligibility should check the model and actual Registry membership.
- The implementation only copies an explicit enabled to the Provider rule's outer layer in the custom branch, never materializing the absent case; the legacy built-in API only migrates the Key, skips account identity, and keeps model/Key/order/context values unchanged. The runtime Resolver and normal reads are unmodified.
- 20 tests across three migration files passed, including real temp-directory round-trips; the old config.json bytes are unchanged, an active enable/disable reversal after upgrade is preserved, and no re-import happens. Not merely mock import output.
- Local review: config location, false preservation, absent default, built-in identity precedence, and new-file authority are satisfied. Account non-disablement is jointly accepted with Todo117, so this item is not marked fully complete early; types/lint and the supplementary eligibility negative cases close at the batch gates.

## Todo121 appended migration and first gate group

- 0022 appended; 19 failing cases went red first, then ran batched with the old full-DB migration and GLM migration, 29 passed. 0020/0021 unchanged, and no database table/column structure changed.
- The formal runner and Reader prove both upgrade paths, conservative skipping, original content/time preservation, failure rollback, and no rerun. Local review passed; see the Todo121 implementation section.
- Root typecheck passed; root lint 0 errors / 41 warnings; Adapter typecheck passed; architecture 0 violations. Full Adapter lint **did not pass**: multiple existing max-lines errors (including migrations.ts, already over the limit before, with this round only appending a registration); the new 0022 file passes lint alone. Unrelated overlong files are not fixed opportunistically; the final gate must still distinguish existing errors from new problems. Log `/tmp/provider-stabilization-20260911-{typecheck,lint,adapters-typecheck,adapters-lint}.log`。The earlier mistaken use of the nonexistent architecture module name cli-adapters has been corrected to the actual zcode-cli; policy and baseline are unchanged.
- Continue with Todo117; the batch gates are not a 19-item completion declaration.
