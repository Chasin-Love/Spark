# Todo123: Historical-Session Capacity Query Decoupled from Execution-Selection Validation

> Status: implementation and re-review completed 2026-09-12; 12 new targeted tests, the final batch gate and Pro real Electron CW01-CW06 all pass. The mobile protocol branch is covered by Bootstrap integration tests; real mobile remote-control hardware passage is not claimed.

## This Round's Implementation and Re-Review Record

- The App gains a read-only entry to query the Registry by a given selection; capacity takes the Runtime's current identity, otherwise the existing restoredModelSelection. Restore-selection validation, formal Model creation and the clearing timing of restore candidates are unchanged.
- One load uses the exact capacity for both history synthesis and the usage seed, returned together to the Gateway; restore the seed first, then top up the live buffer, with no long-term cache or new sync added. Without capacity, no 200k is synthesized; the internal seed maxTokens may be null and usage is still kept. Protocol, desktop continuous/mobile replayable, shared-host and workspace isolation are unchanged.
- Real SQLite + real App + Server each verify that with both clientModes, a missing-tier identity still shows 1M, content is readable and the Runtime is not bound; unknown models open normally with null capacity. Also tested: restore after unknown usage, new events overriding old seeds, one delivery without a second query, current-identity priority and cleared candidates not reviving - 12 items pass. The test fixture initially passed the DB encoding shape to the Store API by mistake; after correcting it to the domain shape, re-confirmed that the two missing-tier cases fail on the old query implementation, then restored the fix and verified.
- The six-file batch: 410 pass, 5 fail; rerunning the same five on pre-fix commit e1a28f23eb in a separate temporary worktree fails identically: three old cold-resume fixtures writing old fields after the migration, the remote Cron denylist, and old Account serialization assertions. Not further fixed. The rest covers Compact, cache, breakdown, full selection and backfill. Bootstrap typecheck was first affected by old Adapter dist declarations and passed after rebuilding the Adapter; root typecheck/lint (0 errors/41 warnings) and architecture pass.
- CW05/CW06 extend the existing Electron E2E: only after the exit barrier, modify the isolated test Session's new selection fields, keeping the body and Compact watermark created by the real UI, then test missing-tier/unknown-model cold reads. On 2026-09-12, after rebuilding App/Agent from `fc757c0ec9` in the Pro isolated directory, the whole group passed; the report title still says CW01-CW04, but the actual run includes CW05/CW06. Log `/tmp/provider-20260912-pro-cold-resume.log`, remote artifact `/Users/dev/provider-stabilization-pro.euQzIZ/packages/desktop/.e2e-artifacts/provider-20260912-pro-cold-resume/summary.md`. Passing in the settings browser does not substitute for this cold-resume acceptance.

## Problem and Goal

An Air historical session shows GLM-5.3-Flash, yet shows about `29,908 / 200,000` of context capacity. The installed package's Built-in config declares this model's capacity as `1,000,000`; the session's new-format selection is missing the thinking tier.

The current restore entry reads the saved ModelSelection and returns it verbatim upward, but only a full execution validation writes it into the Runtime's session selection. The capacity query only takes the selection from Runtime, so with a missing tier it cannot get the model identity, skips the Registry query, and history restore ends up using the default 200,000. It is not the case that an execution Model was created but lacks capacity, and one cannot conclude from this that the actual request was capped at 200,000.

Goal: with a known model identity, query the Registry's capacity without losing config display because the selection is temporarily not executable; when capacity cannot be found, do not show a fake 200k or percentage. Historical token usage keeps its real source.

## Change Plan

```text
Runtime's current session selection; when missing, use the existing restoredModelSelection
                         |
                         v
              Query the Registry precisely by providerId/modelId
                         |
             +-----------+-----------+
             |                       |
      History event restore init       Usage seed backfill
      Use known capacity or unknown    Historical used amount + the same capacity result
             |                       |
             +-----------+-----------+
                         v
               V4 usage projection / snapshot
                         v
                Desktop and mobile capacity display

Create execution Model → full execution validation still runs (not relaxed by this item)
```

### 1. Reuse the Existing Session Identity, Add No Persistent State

- Reuse the restore code's existing `record.restoredModelSelection`, consistent with the existing config seed's selection source; no repeated database reads, no long-term cache or second selection state.
- Keep the rule that restore candidates are cleared once a new selection takes effect; old restore selections must not override the new selection or revive after clearing.
- The capacity query must not use Composer's uncommitted drafts, must not fill in thinking tiers, must not remap across Providers, and must not borrow the default model.

### 2. Provide a Read-Only Path to Query Registry Config by Selection

- Reuse the existing Registry query implementation at the App layer, letting the capacity entry query model config by the passed-in selection; the selection is not required to be written into Runtime first, and no Model is created.
- Use the exact Provider/Model identity; do not gate the metadata query on whether the thinking tier is complete; when the Registry has no such model or no valid capacity, return unknown.
- Do not adjust the Runtime session selection's save/clear conventions; do not change ModelFactory, Submission, Guide or Subagent execution and inheritance semantics.

### 3. Close Out History Restore and Usage Backfill Together

- History event restore rebuilds chat content and initial state; the usage seed backfills the latest context watermark from Runtime/persisted messages. Both may write capacity and must use the same query result; the later stage must not write back the old denominator.
- Cold restore reuses the capacity result obtained once, avoiding the two stages reading inconsistent config; no sync waits, version systems or long-term state are added for this.
- Unknown capacity follows the existing protocol's `usage.contextWindow: null`; no pseudo-capacity like `maxTokens: 0` is introduced, and no fake percentage is shown. The internal usage seed/projection must keep used tokens when capacity is unknown; hiding the capacity panel must not drop usage facts.
- The existing protocol already allows the whole capacity object to be null; no cross-process schema extension is required. Follow the existing unknown-capacity display; no new "used / unknown limit" UI is designed.
- The restore seed must not override real model/usage events that took effect during restore; keep the existing event-priority and same-model capacity-update boundaries.
- Only fix this restore-display chain's default denominator; do not globally delete all 200,000 constants, and do not modify actual compaction thresholds or request output budgets.

## Scope and Implementation Order

Expected to be a small-to-medium fix, about 5-7 product code files plus related tests and specs, subject to the actual interface close-out; correctness is not limited by file count.

1. Update the restore facts and unknown-capacity conventions in `docs/context-window-usage-state.md` and `docs/coding-plan-context-usage.md`.
2. First add the failing tests for missing-tier historical selections and unknown capacity, then implement the App query, restore capacity and internal usage-seed handling.
3. Extend the existing capacity cold-resume E2E, and after the whole group completes, run batch verification and review, instead of rerunning full regression for every small edit.

No database migration, account sync refactor, Registry capability rules, actual model execution objects or quota service are involved. The migration fix for lost thinking tiers is handled by its own Todo; symptoms disappearing after a migration fix cannot substitute for this item's acceptance.

Desktop `desktop-continuous` and mobile `web-remote-replayable` keep consuming the shared V4 usage facts, each keeping its original transport/restore boundary; no mobile Runtime is added, and workspaceIdentity isolation is unchanged.

## Acceptance and Review

- [x] Model exists, capacity 1M, selection missing tier: historical content opens; capacity correct, used tokens unchanged; execution still requires filling in the tier.
- [x] Normal complete selection: the first visible usage projection and later seed backfills are correct, with no flashback to 200k; this round's actual execution and normal capacity updates do not regress.
- [x] Model missing or capacity unknown: no fake capacity/percentage shown, no new anomaly prompt; historical messages and internal token usage are not lost; a later legal capacity displays correctly.
- [x] New selection takes effect or new events appear during restore: old restore candidates/old seeds must not override current facts; Composer only edits drafts and does not change a running session's capacity.
- [x] Cold resume after Compact still uses the compacted persisted watermark, not restored to pre-compact usage; cache/breakdown/cumulative usage keep their original semantics.
- [x] Extend the existing cold-resume E2E and check the shared desktop/mobile display and protocol null branches; environment verification not executed is recorded truthfully, not marked passed.
- [x] Related unit tests, typecheck and lint run in batch; review item by item the selection-identity source, read-only Registry query, unknown-value propagation, event priority and the no-write-back-to-selection boundaries, then mark complete.

## Main Code and Test Entries

- `apps/spark-cli/packages/bootstrap/src/app/create-app.ts`: restore selection and execution validation; in principle unchanged.
- `apps/spark-cli/packages/bootstrap/src/app/session-facade.ts`, `app/types.ts`, `app/provider-registry-selection.ts`: App read-only model config query.
- `apps/spark-cli/packages/bootstrap/src/forge-protocol/server-types.ts`, `server-operations.ts`: existing restore candidates and their clearing rules.
- `apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-runtime.ts`, `v4-bridge.ts`: capacity source and the two restore entries.
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/transcript-hydration.ts`, `product-projection.ts`: initialization, usage seed and unknown-capacity propagation.
- `apps/spark-cli/packages/bootstrap/src/forge-protocol/session-mapper.ts`: real historical usage reads and Compact watermark; verify as needed.
- `packages/shared/src/forge-protocol-v4/snapshot.ts`: existing nullable capacity protocol; in principle not extended.
- `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`: shared display consumer; in principle no layout changes.
- `packages/desktop/test/e2e/conversation-session/context/conversation-session-context-window-cold-resume.test.ts` plus Bootstrap hydration/projection/protocol unit tests.
