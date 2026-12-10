# Saved SSH connection missing credentials after a cold restart

Status: done

## Current evidence

- Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test build; batch
  `r3-server-20261011104332183-3a0c00`, `boundary`, failed after 90.1 seconds.
- Entered the real SSH wizard via 「新建连接」 (New connection) on the settings page, typed this round's container password, finished first setup and created projects A/B.
  The first-run persistent copy appeared, the second project did not repeat it after closing, `remoteBoundaryOnboardingVersion=2`.
- Used the existing safe-restart helper to fully exit the old process and reuse userData. After restart the original project recovered from the snapshot,
  then picking a directory from the device entry reported "没有可用的 SSH 密码或私钥凭据，请返回配置后补充" (no available SSH password or private-key credential; go back and complete the configuration).
- The retained HOME still has one Source and one Connection Profile, and the Profile still carries the password credential reference,
  but `credentials.json` has zero entries. Settings, projects and onboarding state are retained; the whole HOME was not reset.
- The runtime log recorded one `credential.delete` before the first directory operation after the restart. Later re-checks and a read-only probe confirmed
  the path where workspace history re-projection over-deletes Profile credentials; see the next section.

## Root-cause evidence

The same case in batch `r3-server-20261011105317614-4a6780` records: before the restart passwordRefs=1, presentRefs=1;
after the failure passwordRefs=1 but presentRefs=0. So it was not unsaved at first; the loss happened during restart recovery.

The remote history in the retained settings uses a route identity (`remote:ssh:...`), whose target references
`connection-profile:*:password`. When recovering to the canonical `remote:server:*`:

```text
old route history references the Profile secret
  → buildRemoteWorkspaceSessionMutation re-projects to the server identity
  → the new snapshot correctly drops the credential ref the Renderer does not own
  → diff cleanup adds the old Profile ref to credentialKeysToDelete
  → the Renderer calls credential.delete, leaving the formal Profile with a dangling reference
```

A read-only probe with synthetic input against the real current `buildRemoteWorkspaceSessionMutation`: the old entry is
`remote:ssh:127.0.0.1:2222:dev:/work`, the password ref is `connection-profile:fixture-profile:password`,
and the new identity is the same target's server identity. It returned `deletesProfileOwnedCredential=true`,
`saveCount=0`, `entryCount=1`. The probe called no persistence API and did not modify the credential file.

The current `preservesRollbackCredential` only protects old `remote-workspace:remote:*` keys; Profile-owned keys
are not protected. The credential service itself does read-modify-write under a file lock, and no evidence of an in-process stale cache overwrite was found.
The fix should restore the Source Directory's sole ownership of Profile credentials, not rewrite passwords in the case.

## Expectation and impact

A formally saved SSH connection should reuse its credentials after a normal cold restart. Currently the password must be entered again, blocking directory
selection after restart, and making the "no repeat after restart" second half of the boundary copy unverifiable.

Evidence directory: `packages/desktop/.e2e-artifacts/r3-server-20261011104332183-3a0c00-boundary/`,
including `boundary-ack.json`, `test-results.ndjson`, recordings and desktop logs; the failed HOME is kept by the runner.
The test gained read-only diagnostics for credential reference existence before/after restart, without recording passwords or key bodies.

This round does not modify business code, and does not mask the failure by rewriting credentials, auto-retrying or deleting recovery assertions.

`project-order` of the same business baseline with test patch 07 is also blocked by connection recovery after cold start. The runtime read-only probe
confirmed both project rows are offline, settings keep 1 SSH passwordCredentialKey, but that key does not exist in the actual credentials
(passwordRefs=1, presentRefs=0). This is not a drag-step failure; the ordering assertion after disconnect/online was never reached.
Evidence comes from batch `r3-server-20261011125749338-152f05`, and this case is not counted as an ordering regression pass.

The same batch's `recov` succeeded in the old Source cold-start phase; then the Main log first recorded `credential.delete OK`,
and about 4 seconds later the project manual connect reported `Connection Profile requires interactive credentials`.
So the failure in this case's second half has direct credential evidence, and is not classified as "not recovered after more than 7 days".

## 2026-10-12 root-cause fix and regression

Fix starting point `bc61ed5cc95264464937121788277bd40714566b`, business boundary consistent with the incident version above.
`remoteWorkspaceHistory`'s cleanup collector previously treated "keys referenced by the snapshot" as "keys owned by history";
this change uniformly collects only `remote-workspace:` self-owned credentials. Profile passwords and private-key passphrases keep being managed by the Source Directory,
and successful re-projection removing references, capacity trimming and explicit history removal must not delete them.
No retries, password rewriting, credential copying or connection-recovery timing changes were added; the legacy rollback protection and history self-owned credential cleanup are kept.

Real-module regression was added first: successful rekey, capacity trim and explicit removal all failed before the fix, all returning delete intents for the Profile's
password and private-key passphrase; the failure-recovery control kept passing. After the fix that file's 28 items pass, together with
Source Directory's 41, 69 items in total. The existing boundary E2E gained a hard assertion on credential reference existence before/after restart,
still requiring a real directory read to succeed after restart, without recording keys or password bodies.

The fix prevents later mis-deletion; credentials already deleted by the old version cannot be restored out of thin air and still need to be saved again through the existing auth entry.
Rollback only touches the history cleanup helper, and rolling back would re-expose the mis-deletion risk.

### Verification results and remaining blockers

Implementation status: implemented; verification status: partially verified, related cold-start regressions still fail, not auto-committed.

- Type check, lint (207 pre-existing warnings, 0 errors), architecture (0 violations), changed-format and diff checks pass;
  boundary's canonical fixture check passes.
- The affected-test selection covers 397 Vitest files and 4 Node test files. The Vitest batch run passed 4465 items, 1
  inventory manifest check exceeded 30 seconds; a targeted rerun of that file on the same code passed 11 items (1.47 seconds), without changing timeouts or expectations.
  The Node scripts passed 34 items; Source Directory has another 41 passing. The first batch run is not written as all green.
- Remote batch `r3-server-20261012003650390-d1994e`: all 6 executed, **1 PASS / 5 FAIL**.
  Business artifacts were rebuilt with the starting commit plus this uncommitted patch as input; full source manifest SHA-256:
  `86911f42edffb5a382f780bb6b469367606753e8cfcda3ec34fb920b7cf97724`。

| Case | Result | Evidence this round |
| ------------- | -------------- | ---------------------------------------------------------------------------------------- |
| recov | PASS, 176.5s | the 8-day-old connection record cold-recovered and the later manual connect completed, no longer blocked by missing credentials |
| boundary | FAIL, 326.6s | password ref/actual presence both 1/1 before restart and at the end; waiting for A workspace recovery failed, later directory-page assertions not reached |
| mixed | FAIL, 404.6s | runtime probe password still 1/1; cold start only recovered A, B not filled in |
| coldreconnect | FAIL, 242.3s | waiting for A's identity/session convergence after cold start failed, active still B |
| project-order | FAIL, 234.4s | runtime probe password still 1/1; original project recovery failed, later ordering assertions not reached |
| rdux14 | FAIL, 220.0s | runtime probe password still 1/1; A without expiry set failed to recover first, so a 7-day filter cannot be concluded |

The remaining failures continue [workspace recovery issue 15](15-cold-start-open-workspace-siblings.md), and cannot be masked by more password rewriting
or new retries. This round does not modify that recovery path, and does not claim the 29 historical failures are all resolved.
Local evidence is at `packages/desktop/.e2e-artifacts/issue11-20261012/`: `summary.json`,
`case-evidence.json` and the isolated probe output of issue 25. The queue has ended, and the test containers and queue lock are recycled.

## 2026-10-12 final verification complete

A root-cause re-review of issue 15 found the old cold-start assertion conflicted with the new F5; after correcting the acceptance, batch
`r3-server-20261012012923737-60d156` boundary/mixed/coldreconnect/project-order/rdux14
all PASS; the recovery business logic had no extra changes. boundary has password reference 1 and
actual presence 1 before restart, after restart and at the end, and the real directory read succeeds after restart; recov had already PASSed earlier on the same business-fix build.
The new credential regression and Source Directory tests pass, affected tests and necessary code checks pass, and implementation plus this verification are complete.
The previous section's 1 PASS / 5 FAIL is a historical result before the outdated acceptance was corrected, and is no longer a remaining blocker for this item.
