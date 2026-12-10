# Cold Start Did Not Restore the Other Already-Open Remote Workspace

Status: done

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 07.
Batch `r3-server-20261011125749338-152f05`'s `mixed` failed after 407.4 seconds.

## Actual Evidence

`mixed-entries.json` recorded before the restart that both A and B workspaces of the same Source were online, identities different,
active being A; the persisted entries also explicitly contain A/B. It is not the case that there were only two project memberships without B ever being opened.
Early in the cold start only A's navigation item existed; over the following 240-second wait A/B were never observed restored together.

The old Main process confirmed A/B workspace-context-bound and ready separately before the restart. After exit, the new Main
recorded only one connect ready at 21:00:23, whose sessionId matches the already-online A being waited on; no new
ready/bound record of B was seen. This phenomenon cannot be classified as merely a navigation cache omission while claiming both attachments recovered.

In the same batch, `boundary` had B as the last active item; the cold start only observed that item's connection, and waiting 180 seconds for A failed;
that case also recorded Profile credentials changing from present to missing, see [Issue 11](11-ssh-credential-missing-after-restart.md).
Whether the two share a common root cause is unconfirmed.

In the same batch, `rdux14` failed after 251.2 seconds: only B's lastOpenedAt was set to 8 days ago, yet the cold start first failed while waiting
for A, which had no expiry set, with active still pointing at B. The new Main had only one connect ready; the log also has one
credential.delete. This result cannot be classified as "the 8-day filter still exists"; B's independent restore assertion was never reached.
`coldreconnect` in the same batch also stopped at the post-cold-start wait for A to restore (291.1 seconds); all keep the original auto-restore assertions.

```text
Before restart: A online + B online, persisted open set = {A, B}, active = A
Cold restart: old Main/Host exit → new Main/Host → A ready
Afterwards: B never restored (240-second observation); original active still A
```

## Contract and Scope

The [current Renderer restore contract](../../remote/desktop-remote-session-renderer-reattach.md) requires that after Source online,
all open, disconnected, stable identity projects of that window are restored, with no sibling omitted due to workspace age or last connection state,
while keeping the original focus. The current run result does not satisfy full restoration.

The handoff among startup open set, Source online and workspace attachment restore needs checking.
This record does not infer historical data was deleted, nor treat Source connected as every workspace restored.
This round keeps the business implementation; the test only adds actual timeline diagnostics on failure, without adding manual clicks substituting auto-restore.

Evidence directory: `packages/desktop/.e2e-artifacts/r3-server-20261011125749338-152f05-mixed/`;
the same-batch run log keeps the old/new processes' ready and bound records.

## 2026-10-12 Re-verification After the Credential Fix

Batch `r3-server-20261012003650390-d1994e` used `bc61ed5cc9` plus Issue 11's credential cleanup fix,
rebuilding business artifacts; this item's restore logic unchanged. `mixed` still failed at 404.6 seconds: cold-start observation only A online,
B not restored; `boundary` still failed at 326.6 seconds: active B, waiting for A's identity/session convergence timed out.
Read-only runtime probes confirm both cases are passwordRefs=1, presentRefs=1, and boundary's ending evidence also stays 1/1.
So mistaken credential deletion can no longer alone explain these restore failures; Issue 11's fix is not expanded into this item being resolved.
`coldreconnect` in the same batch is still FAIL (242.3 seconds); full batch results see Issue 11.

`project-order` is FAIL (234.4 seconds), `rdux14` is FAIL (220.0 seconds), both stopping at waiting for A to restore with
active still B; runtime password references and actual presence both stay 1/1. The latter never reached the independent assertion of the 8-day-old B,
so age filtering is not concluded from it. `recov` passed, proving not all restore paths can be uniformly judged failed.

## 2026-10-12 Root-Cause Re-review: Retracting the "Cold Start Loses Sibling" Business Characterization

The applicable version is still `bc61ed5cc9` plus the Issue 11 fix. All five failures' runtime settings logs simultaneously contain:
the old `lastWorkspaceSession` A/B projection, and the new `lastActiveWorkspace` single active directory.
`mixed`'s active directory is A, the others' is B; the actual cold-start restore is consistent with the active selection.
`readPersistedWorkspaceSessionEntries` returning only the active directory when the new field exists is virtual project spec F5's
explicit requirement, and cannot be changed back to reading the old list to satisfy old cases. Earlier remote docs treated the old open-set contract as the new contract,
causing wrong problem classification and test expectations; this section retracts the above "must cold-start restore all siblings" characterization.

Real module probes call the read and restore functions with the same active selection/old A+B projection inputs: both A and B active selections generate only
one corresponding tab, no deferredRestore; together with the adjacent legacy import coverage, 30 items passed. The original real failures are end-to-end evidence;
this probe verifies the deterministic boundary of first-reduced candidates, not impersonating an additional full App repro.

`project-order` needs separate correction: the old failure was actually at line 102 (manual connectHost then waiting for the inactive A tab),
line 88's cold-start restore of B was complete. The run log also confirms connectHost success; per G3/F5, connecting a device only refreshes
saved project entries, creating no Renderer tab for inactive directories. The ordering case should assert project online and order preserved.

```text
New active selection A + old projection A/B → reader returns A → A attachment ready (consistent with F5)
The old test keeps waiting for B to appear automatically → timeout → wrongly classified as a business failure
Corrected acceptance: A auto-restores + A/B project entries kept → user opens B → B attachment/tasks usable
```

The recommended fix only adjusts the five E2E cases and the corresponding acceptance docs, adding new-version remote active-directory unit tests; no restore business logic changed.
RDUX-14 directly sets the authoritative active B's lastOpenedAt to 20 days ago, instead of only changing old fields that do not participate in the new restore.
Implementation status: tests and docs corrected, restore business logic untouched. Verification status: planned necessary verification passed.

### Final Targeted Re-verification

Batch `r3-server-20261012012923737-60d156`, the business build reusing Issue 11's verified fix artifacts,
full source manifest SHA-256 is `b7ef08e140b79ff69cda860e617b4f910fc6971e4b56f1780cf6d31bc82811c7`.
This batch only synced E2E/WDIO run inputs; locally added unit tests and docs do not affect this business build.

| Case          | Result         | Valid acceptance kept                                                        |
| ------------- | -------------- | -------------------------------------------------------------------- |
| boundary      | PASS, 141.6s | Active B auto-restored, directory read succeeded after restart, password refs/presence both 1/1, stated non-duplicate |
| mixed         | PASS, 156.3s | A auto-restored, project entries kept, B opened on demand, independent session, original task continued |
| coldreconnect | PASS, 186.8s | B auto-restored the original session, A opened on demand, both continued chatting, auto-reconnect off and manual restore |
| project-order | PASS, 142.8s | Project order and online state after drag, cold restart, disconnect/connect |
| rdux14        | PASS, 132.4s | Authoritative active B set to 20 days ago still auto-restored, A opened on demand, sharing one Host |

Affected Vitest: 408 files / 4531 items passed, Node scripts 34 items passed; types, lint (207 pre-existing warnings),
architecture, 5 fixture, format and link checks passed. This item does not loosen product behavior, nor delete failing branches to turn green.
Issue 25's diagnostic case is separately FAIL; the expected-failure raw Worker evidence has been obtained and is not counted in the above five fixes' acceptance.
