# R3 remote main-chain process document archive

Archived 2026-09-13, process bodies compressed 2026-10-10. These documents record the spec drafts, reviews, implementation plans and live-device testing process of the R3 Source Server remote main chain. Their content has been superseded or merged into the current fact documents and serves only as historical background, not as an implementation basis. The current reading entry is [`docs/remote/README.md`](../../remote/README.md).

| File                                                                     | Archive reason                                                                                                                          |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `r3-remote-ui-prototype-gap-audit.md`                                    | The section 8 implementation contract was merged into main spec section 8.4; the rest is a per-screen prototype gap audit and twelve review rounds |
| `r3-remote-ui-prototype-gap-audit-review.md`                             | Review record of the audit above                                                                                                        |
| `r3-remote-ui-implementation.md`                                         | Implementation record; the "new line resource download default" entry contradicts the code (that preference was revoked 2026-08-28), so main spec section 8.4.4 and ux-spec win |
| `r3-provider-refactor-merge.md`                                          | Provider refactor merge process record; the section 7 leftovers were merged into main spec section 15                                    |
| `r3-controller-remote-row-migration-inventory.md`                        | The per-table inventory was merged into main spec section 9.1                                                                            |
| `r3-source-server-remote-impact-brief.md`                                | Pre-implementation impact brief                                                                                                          |
| `r3-source-server-remote-implementation-review.md`                       | Implementation review record                                                                                                             |
| `r3-source-server-remote-completion-plan.md`                             | Completion plan; product-side gaps were closed with the implementation or moved into the issue ledger                                    |
| `r3-source-server-remote-completion-review.md`                           | Completion plan review record                                                                                                            |
| `remote-domain-simplification-and-conversation-workspace-spec-review.md` | Domain simplification spec review record                                                                                                 |
| `r3-source-server-release-test-plan.md`                                  | Old release test plan; R3-REMOTE-xx numbering is carried by `conversation-session-case-catalog.md`, and the execution plan is taken over by `testing/r3-remote-automation-plan.md` |
| `r3-remote-automation-readiness-2026-09-07.md`                           | Automation readiness record                                                                                                              |
| `r3-remote-environment-readiness-2026-09-08.md`                          | Environment readiness record                                                                                                             |
| `r3-remote-automation-live-run-2026-09-08.md`                            | First live-run ledger; later full results are in `testing/r3-remote-full-rerun-2026-09-10.md`                                            |
| `r3-remote-full-validation-2026-09-08.md`                                | Early full validation record, superseded by the 2026-09-10 rerun                                                                         |
| `r3-source-server-ssh-live-test-record-2026-08-20.md`                    | Live-device record; its baseline commit is not an ancestor of the current HEAD (issue ledger R3-ISSUE-020)                                |
| `r3-source-server-expanded-live-test-record-2026-08-21.md`               | Same as above                                                                                                                            |
| `ssh-project-entry-helper.md`                                            | Merged into `testing/ssh-remote-p0-e2e-plan.md` "SSH project entry orchestration"                                                        |

## Original evidence and how to read it

Each original file keeps its historical entry. The full bodies are frozen in commit `a17a875588b8d66c2bee49236292e174df651363`; read them with
`git show <commit>:<path>` from the entry; historical sections and line numbers follow that snapshot. This commit is a document snapshot,
not the shared product baseline of those live runs. Reading needs the original repo history containing that commit; when a shallow clone or exported copy lacks objects, report the evidence as unavailable instead of inferring verification passed from the entry. Open items from old reviews are checked one by one against the current issue ledger and are not closed by the body compression.

| Evidence | Interpretation boundary that must be kept |
| --- | --- |
| 2026-08-20/21 SSH live runs | The baseline is not an ancestor of the current branch and cannot prove the current HEAD; R3-ISSUE-020 is still to be verified. Original environments, artifact paths, passes and blockers are in the corresponding snapshots. |
| 2026-09-08 first validation batch | Product baseline `2af3a51991`; the original three SSH E2E were 0/3, and later representative passes do not equal a full-suite pass. The original artifact root is `packages/desktop/.e2e-artifacts/r3-20260907-155200/`. |
| Environment readiness / early full run | Connection, login and pairing probes only prove prerequisites; historical FAIL, BLOCKED and cleanup records stay in the original snapshots and are not converted into current PASS. |
| Provider merge decision | Local editing and automatic Provisioning were adopted; the current contract is in [Provider Provisioning](../../remote/provider-provisioning.md), and leftovers are in main spec section 15. |
| Old release plan and review | Stable case IDs are carried by the case catalog; execution requirements are in the current test plan. Historical comments are not new implementation authorization. |

The current verification entries are the [test plan](../../testing/r3-remote-automation-plan.md),
the [September 10 historical rerun](../../testing/r3-remote-full-rerun-2026-09-10.md) and
the [October desktop SSH guide regression](../../testing/desktop-ssh-guide-regression.md). Each report keeps its own baseline, scope and unverified items;
PASSes from different baselines do not add up to a current full pass. Original logs and recordings were not moved or deleted in this reorganization.
