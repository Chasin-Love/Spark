# staging cc580ba72a merge record

## Baseline and scope

- Local before merge: `cf6777b82d`, branch `provider-schema-refinement-20260910`, clean working tree.
- This fetch pinned staging at `cc580ba72a`, 17 upstream commits in total (9 non-merge commits), touching 49 files.
- A normal `merge --no-ff` keeps both sides' commits, with no whole-file ours/theirs and no auto push; the to-be-developed Todo105-113 were not executed.

## Feature rulings and conflicts

| Upstream source | Behavior and handling |
| --- | --- |
| `758fc8568c`, `da708b7d4a`, `8108d4e4db` | Keep the Account unavailable-reason classification, the shared strict schema, and the missing-Key retry for both personal plans. Reasons are runtime state with the Host as owner; the UI uses the common result, never re-querying entitlements or treating a missing Key as OAuth expiry. |
| `2e26360bc9` | Keep the existing spark JWT injection completion for the BigModel embedded website, without changing the login/auth system. |
| `0fedd3c4a2` | Keep the Adapter's same-service Coding Plan historical identity replay compatibility; it only affects the request-local thinking projection, never mapping the current selection or changing historical identity. |
| `0aa4cc61ae` | Keep the Runtime's PDF port passthrough; the old model connection interface is not restored. |
| `f5a802f929` | Keep the share component defaults and callback reference stabilization; Session ownership is unchanged. |
| `7ef23cfad3`, `12cddd0f87` | Keep pre-push not enforcing mise and the Feishu notification service rework, with verification still going through the original gates; no real notifications sent, no external CI credentials adjusted. |

The only explicit conflict was in `steps/steps.md`: both sides' added records were kept. The upstream Todo105 collided with this branch's model-trimming Todo105, so the upstream account status record was renumbered to Todo114 with references updated; historical T105 cases and evidence paths are unchanged.

Implicit intersection: the upstream `runtime-reasoning-provider-replay.test.ts` calls `migrateLegacyModelSelection`, which Todo109 deleted, so all 16 cases first reported TypeError. Per this branch's formal migration ruling, the test was fixed: seed a temporary empty database with the old format, cold-reopen and run 0020; assert the migration keeps all old members and reasoning parts, and that the next two request rounds do not rewrite the migrated historical rows. No old runtime interface was restored, and the thinking content assertions were not relaxed.

## Verification and re-review

- App/shared config/account/notification/database: 11 files, 361 tests passed.
- Share component: 4 files, 48 tests passed.
- CLI Adapter/Runtime/PDF/session migration/rollback reads: after fixing the test above, 6 files, 101 tests passed.
- Total: 21 files, 510 tests passed; root `pnpm typecheck` and Agent adapters/core's own `tsc --noEmit` passed.
- `pnpm lint`: 0 errors / 41 warnings; architecture check 0 violations / 0 baseline / 0 new; modified-test format check and diff whitespace check passed.
- Every group of new upstream behavior has a recorded keep destination; this branch's migration, historical raw-value protection, no re-migration on normal reads, request-local compatibility and Account fact sync boundaries did not restore old implementations. The auto-merged design doc keeps both sides' clauses.
- Re-reviewed with architecture-governance and React best practices; the modules are all currently unmanaged, with no new owner or new cross-layer IO.
- This round did not re-run Pro, full Electron, real phone/SSH or official model network verification; it reuses the component browser evidence upstream already recorded, does not count it in this round's 510, and does not claim a full all-end regression pass.

## Delivery

A two-parent merge commit was formed, with all staging commits entering the current branch; only the merged test wiring and doc numbering/records were additionally fixed. Not pushed to the remote; no real user data changed.
