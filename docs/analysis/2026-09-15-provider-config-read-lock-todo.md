# Provider config pure-read de-locking TODO

- Status: implementation, regression and self-review complete; after committing, push and open an MR to hotfix/3.12.2.
- Feedback: ZCT-2099792881319157760; [investigation report](./2026-09-15-provider-config-lock-investigation.md).
- Scope ruling: this round only handles lock contention. Keeping the last valid config on read failure, plus recovery notification and diagnostics, are designed together tomorrow; settings persistence is not changed.

## Goal and reason

Several Hosts/Agents read the same Personal config about once per second by default, yet all of them take part in the exclusive directory lock, so even pure reads create and delete lock directories/owner files.
App writes already replace the file with a same-directory temporary file plus rename; a normal reader can observe the previous or the newly committed document without waiting for the writer to prepare a new file.
A plain read also carries the Legacy import and format normalization, so the lock cannot simply be removed from the whole read path.

## Behavior contract this round

```text
explicit read -> lock-free read, decode
             ├─ formally normalized file -> return the snapshot
             ├─ file missing and no importer -> keep the existing empty-config behavior
             └─ needs import/normalization -> original write lock -> reread the latest file -> decide whether to write back from the current content

poll -> lock-free read, decode -> compare content version -> keep the existing change notification

update -> original write lock -> reread the latest file -> transform/validate -> temporary file + rename -> updated
```

- `NodePersonalProviderConfigRepository` stays the single file IO and polling owner; no cross-process read/write lock and no second config cache is added.
- Normal reads and pure polling do not create the lock directory, do not write the owner file, and do not wait because another normal writer holds the lock; an explicit read of a non-normalized document may still wait for the write lock.
- First import, normalization write-back and modification must reread inside the original lock; an old document from the lock-free phase must not be used to overwrite directly.
- Lock-free parsing uses exactly the same decoder, encoder and content revision as the existing read; the schema, migration scripts and file paths are not changed.
- The write protocol, queueing, lock budget, lock recycling, private temporary file and rename retry stay unchanged; old-version writers that still use the original lock stay compatible.
- The next poll round is scheduled only after the current one completes. The finally of an explicit read/update must not schedule a second round while a poll is in flight.
- When this Repository has a newer successful write, the result of a poll started earlier is discarded, avoiding an old read returning late and moving observedRevision backwards with duplicate change notifications.
  Only the in-process write generation is used; the on-disk revision is not modified and no config sync protocol is added.
- Readers are only guaranteed to observe a complete committed version; no strict cross-process linearizable read or pre-send sync barrier is added.
- The empty-config degradation after a normal read failure, poll-error and same-version recovery rules stay as they are; this round reduces the trigger sources and does not claim to fully solve failure recovery.
- Registry, UI, account, default-selection semantics and the remote sync protocol are not changed. Default selection and Host/Worker/Standalone reuse this Repository;
  the phone still goes through shared-host, remote still uses its owning Environment, and desktop continuous / mobile replayable are unchanged.

## Boundaries and verification

- The production change is limited to `packages/provider-node/src/personal-provider-config-repository.ts`, reusing the shared common file utilities.
- No UI interaction or page structure changes; regression sits at the Repository and real-child-process file IO layer, reusing the existing Provider save/default-selection/sync tests.
- Verified with Linux local runs; Windows/macOS on-device results must not be replaced by Linux tests. Node/libuv opening ordinary files on Windows includes shared-delete capability,
  and rename uses the operation that replaces the target file; cross-platform verification still has to cover concurrent reads and replacement failures. An external program corrupting the file in place or permission failures are outside this round's guarantee.

## Execution TODO

- [x] Scope confirmed to only the lock contention and the necessary concurrency boundaries; the last two items wait for the joint design.
- [x] Write down this round's behavior contract, verification scenarios and the follow-up joint-design todos.
- [x] Add regression tests first, and confirm the old implementation fails.
  - While another process or writer holds the lock, a normal read still reads the complete config; no lock metadata operations are produced.
  - While a writer holds the lock, pure polling can observe a new version of the formal file, keeping the default fields and rules consistent.
  - During first import and normalization queueing, newer data already saved by another writer is not overwritten by an old read.
  - Two processes concurrently saving Provider/default selection both keep their updates intact.
  - A slow poll interleaving with an explicit read produces no overlapping polls; a late old poll does not overwrite a newer written version.
  - Corrupt files and real write failures keep the original error behavior, and the original file content is not damaged.
- [x] Implement the pure-read / write-back split, adding Chinese reason comments.
- [x] Run the focused regression, the related existing tests, typecheck, lint, format and architecture gates.
- [x] Self-review the actual diff, record test and platform limits, and commit a standalone commit.

## The two items that must be designed together tomorrow (not implemented this round)

1. Keeping the last valid Personal data on read failure: identify the single owner; distinguish a new user with no file, startup that never read successfully, mid-run failure, a legitimately empty file, and
   a file that suddenly disappears; default selection and rules come from the same snapshot; saving and remote distribution must validate the real file and must not treat an old cache as the latest write basis.
2. Recovery notification and diagnostics: distinguish file-read recovery from Registry application completion; error state must converge even when the content version does not change; handle Facade/UI version dedup,
   first-start failure before subscription, concurrent stale results and Environment replacement; failure/recovery events are low-frequency, with lock queue/acquire/hold/release staged,
   and a committed-but-release-failed state must not masquerade as uncommitted; user saves are not replayed automatically and credentials are not leaked.

These two items first get their state model and impact surface agreed together, then spec/tests and implementation are updated; they are not pushed forward catch-by-catch.

## Results of this round

- Production change is only the Personal Repository: normal read/poll de-locked; import, normalization and update keep the reread inside the write lock.
- 10 new IO/concurrency tests, including a real child process reading while holding the lock, late success/error returns of an old poll, and ENOSPC save failure.
  The old implementation's locked-read test was confirmed failing first; the stale-error test was also confirmed failing before the fix.
- Focused Repository / Runtime / default selection / service config regression: 5 files, 46 tests passing.
- Widened Provider Node and config distribution regression: 276 of 277 tests in 31 files passing.
  The only failure is the built-in Map line-break assertion in `zcode-builtin-map-formatting.test.ts`; that test,
  `config/provider/zcode-builtin.json` and `packages/model-option-map` are byte-identical to the hotfix baseline and were not modified this round.
- `pnpm typecheck`, `pnpm lint` (0 errors), `pnpm architecture:check --changed` pass; the changed files' format check passes.
- Self-review added the in-flight poll protection and the successful-write generation check (discarding both stale successes and stale failures); no second config cache was added.
- Linux file IO and child-process verification pass; Windows/macOS on-device and desktop/phone end-to-end were not run and are not claimed as covered.
- This round does not address empty-config degradation caused by other real IO failures, or missed notifications on same-version recovery.
