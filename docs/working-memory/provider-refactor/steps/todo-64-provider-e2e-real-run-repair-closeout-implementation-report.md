# Todo 64 implementation report: Provider E2E real-run repair

> Status: completed
>
> Start date: 2026-09-02

## 1. Implementation baseline

- Start SHA: `64d48f6eee`
- Local workspace: a dedicated worktree
- MacBook Pro run directory: `/private/tmp/forge-todo64-run.SWhC6y`
- Initial evidence: of 55 cases meeting the local environment conditions, 43 passed and 12 failed; 1 Remote SSH case was blocked by environment conditions.
- Current evidence: the currently affected list has 52 cases, 51 passing; 1 Remote SSH case skipped for environment conditions. The difference between the initial and current counts comes from test splitting, merging, and old-case deletion; historical numbers are not presented as the current list.

This report records only real-run evidence and the repairs actually performed. Plan and adjudication boundaries are in
`todo-64-provider-e2e-real-run-repair-closeout.md`。

## 2. Item-by-item record

| Case               | Initial state | Earliest failure point                                                                            | Root-cause class            | Handling                                                        | Targeted result | Group result                       |
| ------------------ | -------- | ------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------- | -------- | ------------------------------ |
| MP-UI-01           | failed     | the test mistook the name-edit button for the details-page identity                                                    | test                | changed to assert the selected Provider navigation identity                            | passed     | Settings UI 7 passed, 1 environment-skipped |
| MP-UI-06           | failed     | the old assertion treated the placeholder as the value                                                       | test                | an empty Overlay asserts an empty value; an explicit `{}` asserts the canonical value     | passed     | Settings UI 7 passed, 1 environment-skipped |
| I08                | failed     | the Helper misread `maxOutputTokens.default` while the GUI saves the formal field `.max`                     | helper              | fixed the Personal Rule readiness Helper                         | passed     | corresponding spec passed                 |
| Repo Wiki settings | failed     | the case carried an out-of-scope no-Provider assertion                                               | test                | removed that E2E assertion; the empty Ready View stays unit-test covered               | passed     | Repo Wiki spec passed            |
| Repo Wiki produces | failed     | the new-model selection kept only the identity, losing reasoning                                                  | production          | uniformly call `completeNewModelSelection()` to form a complete Selection   | passed     | Repo Wiki spec passed            |
| OTB08-OTB10        | failed     | the old expectation double-deducted the assistant already covered by the usage anchor                                      | fixture/test        | cap corrected to 41,671, with the replay fixture and docs synced             | passed     | Preflight spec passed            |
| I20                | failed     | the shared Helper asserted the deleted `budget_tokens`; a cold start also revealed the initial complete Selection was not persisted to a stable event | helper/production   | removed the old-field assertion; persist the initial complete Selection right after Session creation | passed     | I20 spec passed                  |
| I26                | failed     | the seed lacked the complete reasoning/readiness prerequisites                                                | fixture/helper      | use a complete Selection seed and wait for Registry readiness                | passed     | Restart Recovery 4/4 passed      |
| I27                | failed     | the old expectation relied on the deleted Account-first; the Configured Default route lacked replay                    | fixture/test        | assert fallback to a valid Configured Default, and add DeepSeek replay       | passed     | Restart Recovery 4/4 passed      |
| I28                | failed     | same as I27                                                                                | fixture/test        | same as I27                                                      | passed     | Restart Recovery 4/4 passed      |
| I31                | failed     | reselecting the current native option does not guarantee an event; there was also a consumerless transition state                 | test/residual state | changed to a settings-page round trip; deleted the residual state and pseudo reconciliation         | passed     | Settings Transition 3/3 passed   |
| QR-E2E-09          | failed     | the initial failure was not stably reproducible; isolation and the full spec both pass                                          | isolation           | no production-semantics change                                                | passed     | Coding Plan/Quota 18/18 passed   |

## 3. Stage review

### Stage A: shared infrastructure

The shared Helpers are consolidated onto the current fields and the complete Selection; no E2E-specific Registry, old Account API seed, or fixed-model-name inference was added. Config propagation uses the existing bounded state waits; after Template creation, the 2-second polling wrap-up window the user already adjudicated as allowed is kept.

### Stage B: Selection cases

Repo Wiki, I26-I28, and I31 are all done per the current Selection design. The review confirms no Account-first branch was restored in the Renderer; a valid Configured Default is still resolved solely by the Host `preferredSelection`.

### Stage C: unresolved root causes

MP-UI-01/I08, OTB08-10, and QR-E2E-09 all reached reproducible evidence or an isolation conclusion. The only newly found production bug was a cold-start Session not stably persisting the initial complete Selection; it was pinned with a failing unit test and fixed. No failure remains that needs a product decision.

## 4. Final review

- Provider/Selection abstraction: reviewed; keep the Active Model freeze and the Host `preferredSelection` as the sole fallback, adding no Account-first or model-ID specialization.
- Old fields and specialization logic: deleted this round's exposed `budget_tokens` forced assertion, the consumerless transition state, and the old-field Helper; final mechanical search results are in the pre-commit verification.
- Targeted unit tests: Core `runtime-persistence.test.ts` 65/65, Bootstrap `transcript-hydration.test.ts` 61/61.
- Desktop E2E typecheck: passed.
- Desktop E2E: the 51 cases on the currently affected list pass; each group's artifacts are in the next section.
- Remote SSH: 1 case skipped because target credentials are not configured; the rerun condition is providing a real SSH E2E environment, and it does not count as a product pass.
- Root `typecheck`: passed.
- Root `lint`: passed, keeping the repo's existing 35 warnings, no errors.
- Full unit tests: 1533 test files passed, 1 skipped; 13089 tests passed, 25 skipped.
- Fixture validation: the case-local fixtures of Output Token Preflight, Restart Recovery, I08, and I20 all pass the formal check; Settings UI is outside the conversation fixture checker's supported scope.
- Changed-file format and `git diff --check`: passed.
- Conversation coverage audit: blocked by the pre-existing Hooks lifecycle fixture ledger order and a stale generated document; no overlap with this round's changed files, and the Provider closeout did not touch the unrelated baseline.
- Repo-wide `fmt:check`: blocked by the pre-existing vendor/electron docs' illegal HTML and the binary `gb2312.js`; this round's changed files all pass `oxfmt --check`.
- Remaining risks and undecided items: no undecided Provider product-semantics items; Remote SSH remains an environment coverage gap. The two repo-level baseline failures above are honestly kept, not disguised as this round's passes.

## 5. MacBook Pro real-run evidence

How it ran:

```bash
export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
export SPARK_E2E_SKIP_BUILD=1
pnpm --filter @spark/desktop test:e2e:serial -- --spec <spec>
```

Main artifacts:

- I20：`.e2e-artifacts/desktop-e2e-20260902-173941-528/summary.md`
- Restart Recovery：`.e2e-artifacts/desktop-e2e-20260902-174156-345/summary.md`
- Settings UI：`.e2e-artifacts/desktop-e2e-20260902-174305-616/summary.md`
- Repo Wiki：`.e2e-artifacts/desktop-e2e-20260902-174423-848/summary.md`
- Output Token Preflight：`.e2e-artifacts/desktop-e2e-20260902-174448-752/summary.md`
- Settings Transition：`.e2e-artifacts/desktop-e2e-20260902-174518-093/summary.md`
- Coding Plan/Quota：`.e2e-artifacts/desktop-e2e-20260902-174556-904/summary.md`
- I08：`.e2e-artifacts/desktop-e2e-20260902-175316-125/summary.md`
- Bot Automation：`.e2e-artifacts/desktop-e2e-20260902-175427-109/summary.md`
- Feishu Interactions：`.e2e-artifacts/desktop-e2e-20260902-175452-547/summary.md`
- Feishu Streaming：`.e2e-artifacts/desktop-e2e-20260902-175517-896/summary.md`
- Upgrade WebView：`.e2e-artifacts/desktop-e2e-20260902-175542-933/summary.md`
- Context Cold Resume：`.e2e-artifacts/desktop-e2e-20260902-175610-538/summary.md`
- Output Token Budget：`.e2e-artifacts/desktop-e2e-20260902-175644-701/summary.md`
- Turbo Recovery：`.e2e-artifacts/desktop-e2e-20260902-175717-490/summary.md`
- Turbo Switch：`.e2e-artifacts/desktop-e2e-20260902-175755-973/summary.md`

The paths above are all relative to the MacBook Pro run directory. The closing commit is the final commit containing this report, per `git log`.
