# Todo 85: restoring reverted functionality after the staging merge, with item-by-item audit

> Verification ownership update (2026-09-09): this document's remaining under-tested/failed/manually-promoted items are uniformly handed to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification schedule here; historical evidence is kept, and the handoff does not mean the tests passed. The explicit Subagent's old deferral clause was superseded by Todo99's implementation; the Off-Peak Ticket exception and the no-pre-send-sync boundary are unchanged.

> Status: restoration and item-by-item audit complete, 2026-09-07; delivery evidence and explicit exclusions are in the restoration audit table.
> Starting point: `a43049c265`, branch `provider-refactor-e2e-recovery`, including earlier restoration work and other tasks' uncommitted changes.
> Latest progress: all 65 files and related manual handling have ownership and final disposition. Claim/account, navigation, MCP, CUA, Hook, attachment and Goal restorations are all committed; D02/Todo87 is wired into the common layer, Composer, Automation, Bot, Wiki and the idle read-only guard. D01 is explicitly not restored; explicit Subagent auto-matching and idle cross-account/Ticket migration are explicitly excluded. The latest Air four-group retest passed 12/12; other verifications and untested real environment combinations are honestly recorded, not equal to a full-product full regression.

## Goals and scope

Track the reverts and manual handling in that staging merge, restoring correct behavior lost without a ruling. Keep staging by default; only when something conflicts with the current Provider architecture or an explicitly changed product semantic, adapt it or propose a ruling. Technical adaptation must not be dumped wholesale on the user to decide.

- Staging at the time: `16d999f6a48b180b691a4d909479c063580d2ad0`.
- Merge `aaa68edbca`: first parent `88fdfc34e0` was the then-current branch, second parent is the staging above. The parents must not be reversed, and the first parent must not stand in for staging.
- Merge revert `7016d1e09a`, touching 50 files.
- Plugin mixed commit `b9118cc192`, revert `cb16b3c8fd`, follow-up UI `2ee9b8d0c6`.
- Manual handling `0ed79bae57` (SessionPane) and related patches; search history outward for other same-kind conflict handling, and any added scope must record its origin.
- No staging added after the fixed baseline is merged in, Todo 80 is not executed, and this is not an excuse to rewrite the whole Provider/Session architecture.

A commit's presence in ancestry is no proof the feature survives; a revert's presence is no proof it is missing now. Every item must be traced to the current code and its later patches.

## Execution and records

```text
revert/manual-handling patches -> group by original feature -> check original intent and call chain
  -> trace later restorations -> compare against current implementation
  -> fully kept / equivalently implemented / to restore / to rule
  -> write spec, restore tests, adapt code -> verify -> reverse re-check -> update records
```

The detailed process goes uniformly into the [恢复与裁决表 (restoration and ruling table)](../plan/staging-conflict-restoration-audit.md); no more multiple mutually contradictory conclusions. Each group states the original commit, revert location, original behavior, current result, ruling rationale, code location, test result and next step. A per-file index is added so every file inside a revert patch has an owning feature and disposition.

1. Build the complete list. Audit the two reverts and the manual handling first, never passing off a full two-branch diff as the incident scope.
2. Finish the directly-kept items first. Restore the full upstream and downstream by feature; mixed files port only the relevant behavior. Files already changed by other tasks are diffed first, never overwriting parallel work.
3. Architecture adaptation. Keep ModelSelection, the target Host Registry, Account State/Overlay, sparse config and the established migration boundary; never restore the old Provider Store, old Runtime Config or Account-first auto model selection.
4. Items needing a ruling. Record the concrete user behavior, the conflict with current agreements, options and a recommendation; park that item and continue other independent work. Latest rulings 2026-09-07: D01 does not restore pre-send remote sync; D02 was implemented by [Todo 87](./todo-87-selection-view-unified-resolution.md), not restoring the old model-switch helper. No unresolved product blockers.
5. Verification and re-check. Run targeted tests that prove the original problem first, then typecheck/lint; interactions are verified in a MacBook Air standalone E2E worktree, keeping the build version and results. Desktop continuous / Web replayable and workspaceIdentity isolation are kept. "Code exists" and "types pass" must not be written up as a real E2E pass.
6. Commit per feature. Only commit changes verified to belong to this task, keeping others' work; failed verification cannot be marked done. Every commit carries a real Agent session trailer.

## Completion conditions

- Every located revert/manual-handling file has a disposition, every feature has an evidence-backed conclusion, leaving no vague "needs checking".
- Every determinable and implementable gap is handled, with pre/post-restore tests and an overall re-check on record.
- Open items are analyzed far enough for the user to make a concrete choice, never leaving the technical investigation to the user.
- Environment blockers and real test failures are recorded separately, never faked as done; the final report clearly states what is unrestored, awaiting ruling and awaiting verification.
- This task does not count "all of staging is in history" or "only unit tests ran" as restoration success.
