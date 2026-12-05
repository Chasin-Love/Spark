# Todo 91: Fixed Connectivity-Test Prompt Contract

> 2026-09-12: the output budget was carried over by Todo144 and adjusted to a standalone 1 Token; the historical 5,000 budget record in this document no longer states the current requirement, while the exact Prompt contract is unchanged.

> Verification ownership update (2026-09-09): the remaining under-tested/failed/manual-promotion items of this document are uniformly handed over to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification schedule in this document; historical evidence is kept, and the handover does not mean the tests pass.

> Status: implemented, with targeted re-review, offline request verification and Pro isolated-Electron verification completed (2026-09-08). The server-side allowlist was not modified and no real account was probed.
>
> Baseline checked against: `c017752329`, `provider-refactor-e2e-recovery`.

## 1. Confirmed Ruling

The connectivity test uniformly uses the following fixed messages, preserving exact text, case, punctuation, roles and order:

```yaml
system: You are Spark connectivity probe.
user: hi
```

- Keep the streaming execution chain of the current formal Model, consuming the full stream and following the existing error handling.
- Do not restore the staging Start Plan entitlement-probe split, and do not treat "entitlement query succeeded" as a model connectivity success.
- Do not add explanations, internationalized copy, conversation history, tools or another system to this message set; do not let other requests like normal chat, title, Wiki or Subagent reuse this Prompt set.
- The connectivity test of a plain API Provider and an Account Provider uses the same template. Off-Peak stays hidden; no settings-page test entry is added, and no Ticket is fetched or consumed.
- This item does not restore the old Host HTTP Probe, and does not change model selection, account connection, Personal Config, the persistence format or migration.

## 2. Background and Correction Record

The current `testModelConnectivity()` in `core/src/runtime/methods/workspace-generate-text.ts` only sends the user message `Reply briefly to confirm connectivity.`; introduced in `8ea78019f7`, with the text later frozen by tests in `49e1f83710d`.

The old Start Plan helper added the system + hi above in `2ae01c7584`; but `3162baa586` then changed the upper-level normal entry to only query billing/balance. Both fixed staging `16d999f6a48b` and local `origin/staging` `a311537aa6` keep the early return. So "the old helper still exists" does not mean "staging currently sends this Prompt", let alone prove the server-side allowlist has been abandoned.

The user explained the server may restrict account requests by a Prompt allowlist. The client repo cannot prove the current allowlist content or rules; this ruling adopts an explicit fixed template and does not claim the server is configured or a real account has been verified. Do not repeatedly probe with a real account before confirmation.

## 3. Impact and Status Ownership (Impact Brief)

Mode: planning; level: commit-effect / request-content contract. Scope is the connectivity test only; session and recovery semantics are unchanged.

| UI scenario | Shared implementation and display state | Source and validation | Commit/authoritative execution | Mode and isolation |
| --- | --- | --- | --- | --- |
| Account detail model-row test | Detail → ModelRowInput / useModelProviders; inline pending and result feedback | Saved Provider/Model; formal Registry, Request Auth validation | Settings Service → Agent protocol → testModelConnectivity → Model.streamText | Shared Desktop/Web; keep the existing target Environment routing, do not change the current connection |
| Plain/template instance model-row test | InlineEditableProviderCard → same row control and hook | Flush the Provider draft first; the service waits for related writes, the Worker refreshes the Registry | Same as above; API format and option mapping are owned by the formal Adapter | No temporary Registry added, no change to other models or running requests |

```text
click test -> wait for the existing save boundary -> formal Registry creates the Model
                                      |
                               fixed system + hi
                                      |
                        formal Adapter / Request Auth
                                      |
                            streaming request in the current API format
```

| Level | Relationship and checkpoints |
| --- | --- |
| must-inspect | `testModelConnectivity` message construction; the final request bodies after the Adapter converts to Anthropic system/messages, Chat messages, Responses instructions/input |
| should-inspect | the current test `workspace-generate-text-streaming.test.ts` freezes the old user text; replace it with the new contract and add no-history/no-tools assertions |
| conditional | Account requests still depend on current credentials and the normal request-security validation chain; the recovery Prompt must not be used to bypass authentication |
| invariant-only | save/refresh, minimum public reasoning tier, output budget, timeout/retry, error feedback and workspace isolation all hold; Session/Active Model unchanged |
| evidence-only | the old staging helper, the upper-level Service and the old entitlement tests illustrate history; no whole-file restore |

The code-graph tool was unavailable, so the check traced direct calls from the seeds of `surface.provider-settings` / `service.provider-settings`; two layers by default, with cross App-Agent execution points traced further into Core/Adapter. The relevant path is ModelProviderSection → useModelProviders → Provider Settings Service → sparkAgentService → workspace-model-runtime → Core testModelConnectivity. The graph gains this Todo source link; other historical graph semantics are not rewritten for now.

## 4. Implementation and Cleanup Boundaries

1. Before implementation, update the connectivity-test description in the current effective `design/registry/settings.md`, clarifying the fixed template and scope, then write the failing test first.
2. Maintain a single fixed template/named constant at the connectivity-test message construction site; do not scatter multiple synonymous Prompts; no new config item, UI input or protocol parameter is needed.
3. Delete the superseded old strings and their old assertions; do not copy the now-unreachable staging Start Plan helper, and do not introduce Provider ID special-casing.
4. The exact text is a hard contract; protocol serialization reuses the existing Adapter. The final body must keep the system role and the user role, never splicing system into user. If the server requires a specific serialization structure the existing Adapter cannot satisfy, first pin down the server requirement, then discuss the minimal adaptation; never guess and change the request.
5. The output budget (currently at most 5,000 for auxiliary calls), streaming, minimum reasoning, source headers, request-security validation, timeout and retry do not change with this item. Other differences mentioned in the earlier audit were not approved for restoration this round; the source-header risk still needs separate discussion, and completing this Todo cannot be claimed to have cleared all gateway rejection risks.

## 5. Acceptance and Pruning

| Case | Scenario and operation | Assertions/evidence | Status |
| --- | --- | --- | --- |
| C91-01 | Core connectivity test, mock Model collects the request | Exactly two messages, system + user, with fixed exact text and order, no tools/history; a stream error still fails | accepted; unit test to be implemented |
| C91-02 | The three formal Adapters, Anthropic / Chat / Responses, with an offline transport injected | Intercept the final request body, confirm system/user text and roles, stream=true; the request model ID is unchanged, no prompt-contains pass-through | accepted; protocol request test to be implemented |
| C91-03 | Account (Start/Individual/Team) and plain Provider with fake-credential fixtures | Same template; identities and credentials never cross-used; Start still makes a model request, no fallback to entitlement probing | accepted; service/execution-path tests to be implemented |
| C91-04 | Click test from the model row in an isolated Electron environment | The final request satisfies the contract, success/failure feedback works; normal conversation selection and config are unchanged | accepted; E2E to be written/reviewed/run |
| Non-connectivity-test consumers | title, Wiki, normal chat, Subagent | invariant-only; do not change generic generateWorkspaceText or shared helper options to pass this Prompt | not expanded into a global rework |
| Real-account allowlist probing | repeatedly sending different Prompts | pruned; account-ban risk, not an automated verification method | forbidden for this round of verification |
| all brands × all protocols × all themes | full permutation | pruned; the fixed text has no locale/theme branches, and the three protocol types plus account/plain are representative enough | representative coverage |

During implementation, add model connectivity test cases and coverage records following the existing E2E lifecycle; new cases enter pending manual review first; the test transport must never fall back to the real network. Run the isolated-Electron verification on the MacBook Pro, and explicitly list mobile/remote as unverified rather than substituting a desktop pass. Commit after running the related unit tests, `pnpm typecheck` and `pnpm lint`.

## 6. Handover and Unconfirmed Items

- Todo 90 keeps owning the shared add/edit-model draft, independent of this item; MFJS styling and coverage highlighting are under discussion and not mixed into this Prompt Todo.
- The only external unconfirmed item: which fields, roles and serialization forms the current server-side allowlist matches. This records the client target and does not claim the server has admitted it.
- The implementation record is in the next section; offline verification is not equated with real-account allowlist admission.

## 7. Implementation and Review Record (2026-09-08)

| Item | Result |
| --- | --- |
| C91-01 | Core four-identity exact-message assertions red first (4), passing after the single construction point changed; new throw, error event and no-finish failure assertions added, with the original low-reasoning/budget/full-stream and Wiki behavior kept |
| C91-02/03 | `connectivity-probe-wire.test.ts` uses formal config resolution, runner options and the three SDK Adapters, with an offline transport intercepting the final JSON; the six plain/Account identity groups verify exact role text, stream/model, fake-credential isolation and no tools; every request is intercepted with no network fallback |
| C91-04 | pending E2E launched from the real settings model row, case-local loopback server returning success SSE/400 failure; both final requests use the fixed template, and the Personal file, connection selection and Composer draft are untouched |
| Code review | production changes only the connectivity-test message and the named constant; generic generateWorkspaceText, Adapter, Request Auth, protocol, budget, retry and connection state are untouched. Old Prompt assertions deleted, no staging legacy split restored |
| Local verification | CLI 3 targeted files, 32 tests passed; Core typecheck and root pnpm typecheck passed; root lint 0 errors / 40 pre-existing warnings |
| Pro | `desktop-e2e-20260908-102455-529`, 1/1 passed, isolated directory `/Users/dev/zcode-todo93-e2e.88xgST`; the Agent was rebuilt, and reruns only reuse that new build |

The first E2E `desktop-e2e-20260908-102321-138` already showed the success/failure UI, but the failure assertion wrongly expected the original gateway copy; the formal chain normalizes it to `Provider rejected the model request.`. Fixing the assertion per the existing contract made it pass, without changing product error handling for the test.

E2E file: `packages/desktop/test/e2e/settings/manual-review/pending/provider-connectivity-prompt.test.ts`. The fixed allowlist forbids appending a Prompt marker; an independent `E2E_C91_MODEL`, the full message array and a localhost endpoint identify it; synthetic / fast-text responses are only for connectivity probing. It stays pending and does not replace user manual review for promotion. Mobile/remote and real Account networks were not actually tested.

Additionally ran the CLI Core package-level lint: pre-existing failures from multiple unrelated files exceeding 400 lines etc.; the targeted oxlint of the only production file in this change passed. Those unrelated files were not refactored under the cover of the Prompt fix, and root lint still passes; the package-level lint is not recorded as green.
