# Todo 94–97 Execution and Re-review Record

> Latest ownership (2026-09-09): 95C is done (`2c1addd3d8`); 96 explicit Subagent was completed by Todo99; 97 Wiki one-time disk migration is done (`9cd1ae31dd`); the later 98 formatting and keyboard small fixes are also done (`a5fb82ec4a`). All the development entries above are wrapped up, and residual verification is followed only in [Todo102](../steps/todo-102-verification-debt-closeout.md). The history below is kept in time order, and statements such as "three items pending ruling", "pending implementation", "goal not complete" no longer represent the current state.

## Scope and Execution Constraints

- Goal start: 2026-09-08; baseline `00c5fa2e66`, branch `provider-refactor-e2e-recovery`, start-of-work freshness check passed.
- Order: 94 → 95 → 96 → 97. For each item first test, implement and verify, then re-review the requirements and the Provider / Selection abstractions one by one.
- Small blockers are logged and independent work continues; new product semantics or protocol boundaries need an explicit ruling and are not expanded on my own.
- Finally push the current branch, re-review the Todos / commits of the last two days, and advance a runnable E2E on Pro.
- Excluded: Web release, the restored novel, and unauthorized old drafts. Existing uncommitted source, test and doc changes are kept and not mixed into commits as results of this round.

## First-Round Progress and Evidence (historical snapshot, current conclusions at the top of the page)

| Item | Status | Handling and evidence | To verify / ruling |
| --- | --- | --- | --- |
| 94 Wiki unified output Limit | Implementation and re-review done | 15 Wiki-related files / 160 unit tests pass; two formal Electron E2E on Pro pass; private budget removed across the whole chain | Real phone attachment / Windows not re-verified on real devices, Pro passing cannot substitute |
| 95 reasoning map | A/B implementation and re-review done | 340 Provider/Option Map unit tests pass; Pro new level real request, whitelist and smart config regression pass | Renaming the C close level would affect Personal configs that cover only the Map, a separate ruling request was filed, not implemented, not counted as the whole item done |
| 96 offline Selection migration | Core implementation and re-review pass, protocol item pending ruling | Root workspace 438, Agent 73 unit tests; two real interaction E2E on Pro pass | The Host resolution protocol of explicit Subagent is pending ruling, core completion is not written as the whole item done |
| 97 Subagent original field migration and all-domain old field audit | Core implementation, expanded regression pass, all-domain item pending ruling | In-place migration of the user directory, shared formal codec, one-way import of built-in JSON; 4 items on Pro pass; see todo97-selection-storage-audit.md | Wiki reading without writing to disk conflicts with the all-domain one-time migration principle, pending ruling; phone / real SSH not verified |
| Final audit and push | Verified part pushed; goal not complete | todo88-97-final-quality-review.md records findings, fixes and uncovered scope by commit/contract; a0f686fc38 pushed to the current branch | The three rulings are still unanswered, the goal is not marked complete |

## Todo 94 Design Wrap-up

```text
Wiki selection / generation settings (no output budget)
    -> generateText of the target Workspace
    -> the target Model maxOutputTokens Limit already resolved by Wiki (passed as is)
    -> Option Map -> actual API request
```

- Catalog, Page, the tool loop and the compaction final share this chain, and do not compute a budget on their own. Tracing to ModelFactory confirmed it deliberately does not bind the output value, so the existing interface where ModelClient reads the Limit from the target View and passes it explicitly is kept; the Factory is not changed and no default value resolver is added.
- Truncation still fails, ordinary maxRetries and deadline are kept; the extra rescue count is deleted.
- The old generationOptions.maxOutputTokens is ignored on read and not carried on normal writes, and history is not rewritten in bulk.
- The existing difference in overlapping tests is the supportsJsonSchemaOutput rename; this round does not revert it, nor claim that change.
- Found and corrected the stale `BUILTIN_MODEL_PROVIDER_IDS.zai` in the Wiki tests: the runtime value is undefined and could produce a false pass; a named test Provider is used instead.
- The first-round ModelClient red light fixed the old budgets of 16384 for the catalog / 8192 for the body; the new assertions require both paths to use the test model's 32000 Limit as is, 12 pass.

### Todo 94 Verification and Second Re-review

- Final related unit tests: `pnpm exec vitest run packages/services/test/repoWiki packages/ui/test/repoWiki packages/shared/test/repoWiki.test.ts --reporter=dot --silent`, 15 files / 160 pass. Covers two kinds of requests, several model limits, tool loop/static fallback/compaction final, old Wiki/Draft reads without writing to disk and normal save removing the old budget, ordinary retry on truncation, cancel and timeout.
- Pro isolated directory `/tmp/forge-todo94-97.qBney3`, source is baseline HEAD + current source diff; the original Pro workspace and user data were not modified. Dependency download hit an SSH keychain error, and nothing was unlocked or credentials changed; the dependencies of an existing isolated repo with the exact same SHA256 lockfile were reused, and the current desktop source was rebuilt.
- Pro formal E2E: generation-settings and generation-produces-wiki pass. Evidence directory: `packages/desktop/.e2e-artifacts/desktop-e2e-20260908161324585-p92955-4b3566c99ee6dd7f` (inside the Pro isolated directory above). The first run of the generation case still clicked the single disabled level menu, the current UI is a fixed value, and it failed because the test was stale; adjusted to verify the fixed value and re-run passed, with no change to product reasoning behavior.
- Second re-review: catalog/body/failed-page completion/auto refresh no longer have a Wiki budget override; ModelConfig takes the Limit from the target View, ModelClient passes it in as is, and the final Model validation and Option Map are unchanged. No Factory default value, Provider special case, remote send sync or mid-run model switch.
- The UI removes two entries and the bilingual copy in the shared component, with no new styles; it cannot be claimed that phone real devices, Windows or real vendor requests are verified. The E2E uses L2 mock, and the actual API fields are still covered by the existing Map contract tests.
- The commit scope excludes uncommitted changes such as the original supportsJsonSchemaOutput rename; the specific commit is tracked by the corresponding Todo94 commit and the Git history of this execution record.

## Todo 95 A/B Implementation and Re-review

- Red light: first fixed the 19 old dedicated expressions and all rule positions; the original config equivalence test passes, and the request tests for the missing fallback of the three APIs fail. Then only the config was modified, revision 10 → 11, avoiding different content under the same revision.
- `pnpm exec vitest run packages/provider-node/test packages/provider/test packages/model-option-map --reporter=dot --silent`: 24 files / 340 pass. Dedicated legal inputs compare the final JSON one by one; the two base bodies are tested separately for empty fields and existing fields, budget and null, preventing omission from being written as deletion. Illegal values are rejected by the common validation, and the Map does not guess the highest level.
- The old completeness test asserted the expression contains `"effort": "max"`, which no longer applies to pass-through; changed to assert the corresponding request after compile and execution, instead of lowering it to string existence.
- Pro: C91-04 and SC90-01 of `desktop-e2e-20260908162732756-p93660-3b18fc076970b932` pass. The new case got stuck twice on the WebDriver setValue clear causing the inline editor to exit; after confirming the input had entered edit state, keyboard select-all replace was used, and `desktop-e2e-20260908163135228-p95033-03a4490e97708607` passed and captured the real Model request. It is not a fix that loosens the Map or bypasses saving.
- New pending case `provider-reasoning-fallback.test.ts`: really adds an unknown model, writes only values=[high]; the Personal map is still default, and the network body contains four groups of high fields, the original model, the original probe Prompt, output 5000 (budget of the existing helper call), no thinking budget, and the config is not rewritten by the test request. It does not depend on real quota; pending manual review, not promoted on my own.
- Mechanical diff comparison: with the revision and reasoning map removed, the old and new whole Built-in JSON are identical. Dedicated Rule value domains, API/site/template/Provider matching, priority, model capabilities and the maxOutputTokens Map are all untouched; no Runtime change.
- The real semantic change is the fallback only: including a known model that has no dedicated Map under some API, going from `{}` to an explicit field turn-off; this is the confirmed B boundary, and it is not claimed that all compatible APIs are lossless. User Map-only and fixed configs are still overridden by the original Overlay authority.
- C not implemented: asked whether to defer renaming the close level or continue designing source compatibility; until answered off/nothink are kept and native none is untouched. The A/B completion record must not mask C.
- Todo96 explicit Subagent integration filed a separate request: suggest the Agent delegate to the owning Host's public getView before starting a subtask to resolve and freeze, without changing config or falling back to the parent model; a strict protocol extension is needed, pending user ruling.

## Todo 96 Process Record (not yet complete)

- First group of shared identity/Bot tests: 5 files / 37 pass; the old string keeps the explicit identity, model and level even when the candidates are empty. Delete the BotsRepo migration context and the Host's readMigrationAccountAccess, without affecting the real connection setting migration/OAuth.
- Automation/Wiki: the injected callbacks used only for migration are removed, replaced by storage + static conversion; the related 2 files / 76 pass (a later full run still needs a re-run). New fields first, SQL NULL vs JSON null distinction, CAS, and no write-back of old files are kept.
- Session: first added a real SQLite restore test, reproducing three original intent losses (deleted Provider, deleted model, invalid level). After the fix 12 pass; Runtime still binds only selections that pass Registry validation, and the restore result returns the saved intent.
- The Session Store has dropped the migration resolve callback and keeps the transaction/CAS; the old async account wait tests are changed to offline import without the account interface, concurrent idempotency and new-selection-first tests.
- The knip full-repo check reports existing unused items, and no bulk deletion was done based on it; dep:refs gives Host references for protocol symbols but misses the independent Agent workspace, so rg was additionally used to trace Agent imports, protocol strings and tests, to avoid wrong deletions.

### Todo 96 Core Verification and Second Review

- Root workspace 28 files / 438 pass: the whole Bot group, Subagents, Automation Repo, Wiki selection, SparkAgentService, shared identity, Account resolver, Host dispatch, Draft control. Agent 6 files / 73 pass: real SQLite migration, App/Protocol restore, Subagent initialization and cold restore. The first Agent test hit an old adapters dist, and was re-run after rebuilding contracts/adapters, without masking the old build by changing assertions.
- Root `pnpm typecheck`, `pnpm lint` and Agent bootstrap typecheck pass; Lint 41 warnings / 0 errors. Final cleanup of existing unused items is counted separately, and zero warnings across the repo is not claimed.
- Delete the `session/resolveLegacyModelProvider` RPC dedicated to old migration, the Host assembly callback and the Agent injection; the real account connection migration/OAuth query is untouched. The Protocol restore tests cover both continuous/replayable, and assert that restore does not send this migration RPC.
- The original cross-Workspace global cache of the Bot menu would show models of other Hosts after the target View failed; that cache and the local borrow path are deleted, the original persisted selection is unchanged, and it is re-read normally after the target recovers. The regression test explicitly saves a real Bot context and then covers the same path with a different remote identity, and an unpersisted test context must not be used to fake a successful switch.
- Pro `desktop-e2e-20260908170825961-p95934-accbbb3745ff04c4`: SR87-01 and SR87-06 / SM96-02/05 pass. The latter implants an old SQLite selection after the isolated Electron stops; the current Team does not affect its fixed migration to Individual, the actual request of Run now uses Team/high, and the task's original intent and the old rollback column are still kept. The pending case was not automatically promoted.
- Second review: no new storage version; no change to history messages, the selection in execution, or the off-peak Ticket; no pre-send sync added. The final Registry validation of Runtime is kept, but the original intent is no longer deleted from the restore result because of it. The redundant listAutomations pre-migration call before Desktop dispatch is deleted, and the actual Repo ensureReady guarantees the offline migration is complete.
- Remaining: the execution-side public resolution protocol of explicit Subagent is pending ruling; the current Markdown in-memory import will be replaced by the Todo97 in-place user directory migration, and this transitional state is not taken as final completion. Real SSH and phone real devices are not yet re-verified.

## Todo97 Core Implementation and Second Review

- Shared formal Markdown codec and Node file migration; Host and the independent Agent handle the user directory first, and project/plugin are not in the write scope. Delete the whole-profile in-memory identity conversion, the Markdown intermediate-state double read and the Host duplicate parser.
- Built-in JSON is first imported one-way and written to disk, then the new map is read formally; a new value that is empty/bad/missing a level cannot be revived from the rollback old map.
- Per-storage tracing is in the [audit table](todo97-selection-storage-audit.md). The thoughtLevel of Session entry is confirmed to be the staging published form, and is moved from the ordinary codec to the SQLite migration entry; the history message display decoder is kept and must not be confused with current selection restore.
- Root 61 files/900 tests, Agent 17 files/201 tests expanded regression pass. The second review added a custom: Provider ID encoding ambiguity red light, and after the fix the shared 3 files/25 tests pass. Root typecheck/lint and Agent bootstrap typecheck pass.
- Pro `desktop-e2e-20260908172422561-p96860-3f1d8f499a4468d5`: three SE + I20, 4 in total pass, with the saved artifact and the actual child request verified separately; the final-source re-run `desktop-e2e-20260908173630157-p97784-4db43b3562850f6d` also passes the same 4.
- Small blockers continue to be logged: Wiki old file reading without writing to disk conflicts with the 97 one-time disk principle, a ruling was requested; no rewrite on my own. Phone real devices/real SSH not tested. The unreleased intermediate state is not reverse-migrated, and the Off-Peak Ticket exception is unchanged.

## Final Combined Regression and Recent Quality Review

- The [Todo88–97 quality re-review](todo88-97-final-quality-review.md) is on disk, including two over-compatibility spots for new fields introduced by this round itself and found in the second review; tightened with negative tests. 13 files/184 tests and Wiki UI 5 files/25 tests pass, root typecheck/lint pass (39 warnings/0 errors). Existing uncommitted file changes are kept, and only the two unused items of this round were cleaned.
- Recent settings/account supplements 29 files/420 tests, connection migration and selection supplements 6 files/62 tests pass; the groups overlap, so counts are not summed.
- Pro `desktop-e2e-20260908173912732-p98589-498cb410db57162d`: 13 pass, 1 real remote skipped; `desktop-e2e-20260908174309069-p99900-5e27de7ecbaf9767` after rebuilding the final source: Wiki two items, Probe one, API fallback one, Subagent I20 one, 5/5 pass.
- Committed: 94 `a56dc32c26`, 95A/B `9b0f11e996`, 96 core `dd38abe9fb`, 97 core `0c32ba2b59`. The later second-review patch and push result are in the corresponding commit/final reply; pending rulings are not written as implementation complete.

### Push and Committed Version Re-verification

- After the `a0f686fc38` second-review patch, a normal `git push origin HEAD:provider-refactor-e2e-recovery` succeeded. The pre-push lint and the direct/related unit tests triggered by the 103 changed files pass, with no hook bypass; the remote actually advanced from `7cd5f57462` to `a0f686fc38`.
- The 7 overlapping source/test files of the original workspace have existing uncommitted user changes, which were not mixed into the commit. In the Pro isolated copy these 7 files were replaced with the HEAD version, then Wiki, old Provider import and protocol tests were run, 11 files/198 tests pass, avoiding a false green that depends on uncommitted changes.
- This time m2 was not pushed, later staging was not merged and Web was not released; phone/real SSH skipped items or pending manual review were not taken as complete. The goal stays active, to continue after the three rulings on 95C, the 96 protocol and 97 Wiki.

### SA97-09 Execution-side Re-verification

- In Agent `packages/bootstrap/tests/subagents.test.ts` a user/project/plugin comparison within the same load round was added: three identical old Provider configs, the real loader executed twice in a row, the user file changes only the Provider part of model, and the project/plugin file bytes and explicit old identities are unchanged. It is not judged only from the static call graph that plugins will not migrate; this item does not pose as actual subtask request verification.
- 9 tests of the Agent related init/loader two files pass; root `pnpm typecheck`, `pnpm lint` (39 warnings / 0 errors) and Agent bootstrap typecheck pass again. This only strengthens the scope protection tests already ruled on, with no product behavior change and not crossing the three pending ruling boundaries.
