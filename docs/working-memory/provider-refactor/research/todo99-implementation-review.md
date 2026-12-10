# Todo99 Implementation Re-Review and Verification Ledger

Date: 2026-09-09. Baseline `86bbe157c88e8e599694afb53c39f6dac125ac08`; implementation in the recovery worktree, not covering other Provider doc/migration changes existing at the same time. Scope follows the shrink decisions of [Todo99](../steps/todo-99-worker-account-selection-repair.md).

## 1. Impact Surface and State Ownership

This round adds no page, menu or ModelFactory. The UI still consumes the View of the same target Host; what changed is Host/Worker delivery, explicit subtask resolution and Bot/attachment dispatch. Desktop and phone showing the same surface does not mean delivery or workspace identity can be mixed.

```text
settings/identity/entitlement -> Account result -> Host applied Registry
                        |
                  existing Client queue (read + RPC)
                        |
                 Worker Source: received
                        |
             config source match -> Registry wholly applied
                        |
           common Facade + original selection -> temporary effective selection
                        |
                submit/dispatch pins this selection
                        |
                ModelFactory exact validation
```

| State | Sole owner | Explicitly not done this round |
| --- | --- | --- |
| Original persisted selection | The original store of the Session, task or profile | Do not write empty on query/refresh; do not create a Bot-bound model choice |
| Account current/entitlement/dynamic models | The single result of the Host Account Source | Do not write current into Provider config; do not expand to ordinary Providers/off-peak |
| Worker executable set | The Worker applied Registry | Do not treat Source received as applied |
| This model | admission-pinned Selection / Active Model | Factory does not remap, and a pinned request is not replaced because of background updates |
| Phone connection and recovery | The existing shared-host attachment / replayable | Do not start a separate phone Host/Agent, do not change desktop continuous |

## 2. Per-Item Re-Review of the Five Fixes

| Item | Implementation and evidence | Not overstated |
| --- | --- | --- |
| P100-01 full states | shared strict schema, Host serialization, Worker parse/source carry it end to end; an ordinary hosted account with entitled=true and no current is rejected. Real Built-in tests cover the personal→Team→personal Registry sets and Facade results | A single-machine in-process round trip is not real SSH deployment upgrade verification |
| P100-02 received/applied | Changed to receivedRevision; a failure does not record a successful receive. Same-value replace=false still refreshes. The protocol Server calls the production delivery method to verify Source B/Registry A, then config B is applied | Keep the ensure/queue, no lifecycle rebuild and no new latest barrier |
| P100-03 explicit child | The Node Facade constructor is shared by Host/Worker; passed through DI into Core, Workflow and Script. Override wins; explicit failure cannot inherit; implicit keeps the parent Active Model | Ordinary children and Script children with the current config disabled cannot create Subagents again; infinite nesting usable for tests is not fabricated |
| P100-04 Bot | After binding, read the Session full original selection → same View → send passes the effective selection; invalid is not dispatched and the original intent is not changed. `/model` and reasoning save to the same Session immediately, and the full setter validates before saving | The synthetic Bot harness is not substitute evidence for Feishu/real Worker requests |
| P100-05 attachment | The task adapter, Agent parameters, strict protocol and Core intent all carry Selection/modelExecution; execution credentials only enter non-persistent dependencies. The legacy background waits for a real completion before releasing this round's attribution/controller | Legacy send is not constructed into a new V4 replay/ACK path |

New evidence on the actual creation chain: `workflow-effective-selection.test.ts` runs a real Workflow child, whose Agent tool starts an explicit Subagent, and asserts the final model execution uses the new Provider with the parent Session and profile unchanged.

`session-selection-cold-resume.test.ts` creates a real persisted Session, closes the App/SQLite after a full setModel, reopens the database and App and resumes, and the final model execution observes the same Provider/model/high; an invalid full selection leaves no half-applied change. The model executor is an isolated stand-in, so this is runtime integration evidence and is not written as online-model or cross-device E2E.

## 3. Per-Entry Conclusions for Consumers

| Entry | Check result / decision |
| --- | --- |
| Composer | `useModelSelectionView` subscribes to the target service; a consumer carrying the original intent re-reads after the event and does not directly accept a broadcast result without caller intent; generation/requestId drops stale replies. A read failure keeps the ready View. Existing tests pass; React was not changed this round |
| Scheduled tasks | `automationModelSelection.ts` getView(selection) at the new submission boundary, fails on issue/missing tier, returns effectiveSelection; preferred is used only when no selection is specified. A pinned run is not re-resolved. Existing tests pass |
| Wiki | `RepoWikiModelClient.readConfig(resolveIntent)` explicitly distinguishes new generation from post-pinned pages. The former carries the selection to get the effective value, the latter keeps the pinned config; workspaceIdentity is passed to the target read. Related existing tests pass |
| Explicit/implicit Subagent | Explicit goes through the Worker-local common port; implicit, internal override and execution scope are not remapped. Both the actual Agent tool test and the recovered-child re-input test have request assertions |
| Workflow | The explicit profile of the real Workflow child Runtime is verified; the parent Workflow itself inherits the original Session execution convention, and no model is auto-picked for it |
| Script | `agent(..., opts.model)` is the current explicit program-call parameter, an exact provider-qualified selection; without it the parent selection is inherited. A Script child is forbidden to start a Subagent, but DI still passes through. This round did not change the semantics of that program interface |
| Title / Goal title | The sidecar uses the explicit title config or the Session selection, applies the existing auxiliary low-cost option after exact creation; it is not arbitrary UI draft consumption. No new UI model-picking entry was added, this round did not change its contract, and it is not claimed to follow the account automatically |
| Compact | While running it prefers to reuse the input Active Model; the default independent path creates exactly per Session. Each request inside compaction cannot be treated as a new user intent; kept this round, no swap inside the Factory |
| Memory | Extraction captures the Model that produced the work; Dream creates exactly from the Session by default. `captureProjectMemoryAgentContext` pins the model and context; this round does not redefine the Dream scheduling contract |
| Off-Peak | Ticket/selectionScope/requestAuth are pinned together with the input; the attachment fills in execution dependencies, and the original Ticket does not migrate across accounts; an internal override is not blocked because of a profile failure |
| Bot busy/Guide/queue | This round's resolution is added only on the idle new-input branch. The existing busy branch keeps the CommandInbox/accepted-input semantics, with no dequeue remap or second accepted queue |
| Phone/SSH | New reads use the task target's workspaceIdentity; the Session setter/attachment protocol reuses the original service, and attachment, owner/lease or deliveryKind are not changed. Actual deployment/multi-device same Session still needs separate product evidence |

"Kept" here does not mean every historical auxiliary feature already implements the future multi-account product; it only means they are not conflated with Todo99's decided new-intent/pinned-execution boundary. Todo101 is out of this round's scope.

## 4. Two Local Races

### R100-02: Reproduced and Locally Fixed

A controllable Source.read delay made the old implementation log a delivery order of account-4→account-3; the original queue serializes only RPC, not reads. Moving read into the same Client original queue made the test fail first then pass, and the full Host providerRegistry test passes 14/14. No new merge queue/clock/retry.

### R100-01: Observable Scope Switch Reproduced and Locally Guarded

Isolated in-memory experiment: readSettings first gets the personal selection of A, then identity changes to B and settings to Team; identity/API queries use B, yet the output is personal current=true, Team current=false. This is not a guess that "any async has a problem".

The Resolver now copies this round's settings and re-reads identity and settings at the end; an observable change rejects this round's result. In particular it guarantees previousScopes is not updated before rejection, otherwise the unpublished B would pollute the last-known-good judgment. Both interleaving tests (switch connection, switch identity) fail first then pass, and a later successful round still resets previous correctly.

Limitation: no global monotonic account generation was introduced, so it cannot claim to solve all A→B→A or post-query-switch cross-service atomicity. It keeps the original AccountService event/failure recovery and allows a full old snapshot to be temporarily usable; a future global account assembly rework is handled separately.

## 5. Verification Ledger (continuously appended; partial passes do not pass off as complete)

Run this round:

- Bootstrap account, protocol selection, Session facade, Provider runtime, Workflow: 6 files 28 cases pass; plus 1 new SQLite cold-restore case passes.
- Core/Subagent/Script/Workflow/protocol whole group: 167 pass, 1 fails. The failure is the baseline remote Cron denylist, detailed in the next section; not all green.
- Host providerRegistry: 14 pass, including the delayed-read out-of-order regression.
- Account Resolver + AccountService: 24 pass.
- Composer hook, scheduled dispatch, Wiki client/target, AccountService: 5 files 38 pass.
- Root `pnpm typecheck` passes; bootstrap `tsc --noEmit` passes; `pnpm lint` 0 errors, 39 existing warnings. These checks need to run again after the final increment.

Test fixture correction: the old template of process-provider-registry-runtime lacked the nameMap/config shell, models lacked the required reasoningLevel, and the Personal fixture carried deprecated matchRules, causing 4 failures. Only the test input was aligned; the production Schema was not loosened and no compatibility with an unshipped format was added; all 10 cases pass again.

Product verification: on Air a new isolated directory `/Users/dev/forge-todo99-e2e.AurUlf` was created without touching the running daily App; offline install still failed with keychain -25308 because of a private CUA Git dependency. The user authorized switching to Pro, where managed SSH is available, in the isolated directory `/Users/dev/forge-todo99-e2e.1lO3PN`. W99-E01..06 stay pending until the corresponding request/process/cross-device evidence is obtained; they must not be promoted on this page's integration tests alone.

### Additionally Found Existing Failures

The `forge-protocol.test.ts` "remote SSH/WSL disables all Cron by default" still fails: the actual denylist has only Bash, while 4 more Cron are expected. The baseline has the same difference; the production source keeps the unused remote tool constants/identity import. The assertion was not deleted for an all-green, and Cron product semantics were not changed on our own; the original disable contract needs a separate check.

## 6. Doc and Graph Corrections

Codegraph is currently unavailable; review is by actual symbols/call chains, and a whole-repo index is not claimed. The functional graph's old "explicit Subagent still waits for protocol design" was updated to this round's actual DI assembly; the Node Facade, Subagent resolver codeSeeds and the Todo99 link were added. Lifecycle unification, a standalone CLI, migration and Todo101 are explicitly not included.

Also corrected the stale paragraphs of the Agent tool chain docs: the formal Markdown fields were decided back to `model` / `thoughtLevel` by Todo97, and cannot keep being written as the dual-read priority of the unshipped `modelSelection`; this is a doc correction, and no migration code was added this round.

## 7. Pro Real Device and Final Wrap-Up (2026-09-09)

Test directory `/Users/dev/forge-todo99-e2e.1lO3PN`, Node 24.14.0, Electron/Chrome 146; using an isolated copy of the current worktree source, without changing the Pro daily data or Git checkout, and without touching the keychain. The code baseline is at the top of the page, plus the Todo99 changes pending commit. A build without `.git` shows unknown, so the build-embedded version cannot replace the source recorded here.

| Case / run | Result and actual evidence |
| --- | --- |
| `conversation-session-model-provider-effective-selection`, `desktop-e2e-20260909104713317-p13081-192c13543a9c637f` | 2/2 pass: unsent original selection kept, Team/high actual request, old scheduled selection actually dispatched |
| `conversation-session-worker-effective-selection`, `desktop-e2e-20260909111544019-p19700-8c54b26069ee4be6` | 3/3 pass: W99-E01, E02/E03/E06, E04; see the evidence tiers below |
| `bots/manual-review/pending/bot-effective-selection`, `desktop-e2e-20260909112059410-p20639-1fd964b954aa4d72` | 5/5 pass: available/unavailable after binding, proactive highest tier, first dispatch/menu keeping the original intent; this group is still a synthetic task harness |

Each run's `summary.json`, `summary.md`, `test-results.ndjson` are in `packages/desktop/.e2e-artifacts/<run>/` under the test directory above; model request evidence is also in `network-capture/coding-plan-data-plane.json` and `upstream-provider.json`. Large WDIO logs are not checked into Git.

- E01 uses real Electron, Host, Agent tool and child Runtime, capturing adapter model-io: profile original personal Provider → actual Team same model/high, the parent session still uses DeepSeek, and the Markdown bytes are unchanged.
- E02/E03/E06 are real-machine Node Host → real stdio Worker, not pretending to click a phone page. The Bot entry reuses the production Task adapter; only the IM and account upstream/model HTTP are isolated stand-ins. The next-round request is Team/high, `/model` is immediately max, `/think low` is saved immediately, resume after disposing the Worker keeps low; the attachment uses execution/high with FIRST/SECOND ordered, and Session low is not overwritten.
- E04 controllably keeps Worker A, Host B; the original test first exposed a real defect rather than just a fixture issue: ModelFactory fails outside the inner Turn catch, only logs, with no TurnError/V4 error. A new Core red test proves the event count is 0; the local fix catches Model creation, and the existing outcome reused, unit tests and Pro all pass. Acceptance includes `turn.failed`, V4 `phase:error`, no new model request sent, and the Session original selection unchanged; after delivering B, resubmission actually succeeds. No new send synchronization barrier was added.
- The 3 new cases are not promoted to formal directly. The fixture check passes but with marker warnings: Account requests are handled by the existing independent Coding Plan mock data plane; the rejection marker should not send HTTP at all; `E2E_PLAN_NON_DEFAULT_MODEL` is a constant name and PARENT_DONE is response text. DeepSeek's two parent requests are recorded as synthetic/fast-text in the case-local manifest. Later Docker/formal promotion needs the corresponding fixtures collected through the original manual process, and the current warnings are not treated as production request anomalies.

Final checks: root `pnpm typecheck` passes; `pnpm lint` 0 errors, 39 existing warnings; Core build, Bootstrap typecheck, desktop typecheck:e2e pass. Host/shared targeted 7 files **257 pass**, Agent/Core/Bootstrap targeted 10 files **81 pass**, existing desktop/remote/web service regression 6 files **42 pass**. These counts are per-round scopes and repeated runs are not accumulated as independent case counts. The existing Cron failure of the previous full protocol group stays in section 5, not passed off as a whole-repo all-green.

**Final second decision:** the user replied "not yet, leave it alone for now", explicitly deferring the same-version Web page and the W99-E05 phone shared-host + SSH joint real device. This round's implementation and review can wrap up without claiming that item passed. Sync lifecycle, A→B→A global transactions, a standalone CLI and Todo101 stay not done per the original decisions. Releasing Host/Worker must use the same batch of protocol artifacts; this round did not deploy the Web package for the user.

### Independent Re-Verification of the Committed Source

Implementation commit: `b4ffe44db0` (`fix(provider): complete worker account selection repair`), not pushed. After the commit, the other uncommitted migration source/tests in the Pro isolated copy were reverted to the files of that commit, without changing the local original workspace. Desktop and Agent were rebuilt, and the Worker effective selection spec **passes 3/3 again**: `desktop-e2e-20260909112629814-p20925-4b9a692d8243878d`, with the same artifact path rules as above.

Also checked by Git blob SHA-1 the `.ts/.tsx/.json/.mjs/.cjs/.yaml` under `packages`, `apps/spark-cli` and `config`: **6,754 files identical to the implementation commit, 0 differences** (the only first difference was an unsynced new Core unit test, filled in later; it did not affect the earlier execution artifacts). This avoids endorsing this commit with test results that mixed in other dirty production source. The deployed package version unknown, build caches or old pass records were not used as source proof.
