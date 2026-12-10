# Todo144: connectivity test uses its own 1-token output budget

Status: implementation and verification complete; Pro desktop E2E, targeted unit tests and re-review added 2026-09-15. The user confirmed and authorized implementation 2026-09-12.

Later ruling (2026-09-17): Air's OpenCode Go Luna rejects 1 token in real testing, requiring at least 16; the user confirmed unifying the connectivity test budget at 512, with the implementation entry in [Todo159](todo-159-connectivity-512-token-budget.md). The original implementation and verification history is kept below; 512 was implemented 2026-11-02, subject to model output caps, and real Air / OpenCode Go acceptance is still to follow up.

## Rulings and boundaries

- A connectivity test is not content generation and no longer reuses `auxiliaryModelOptions()`'s 5,000-token budget; Core `testModelConnectivity()` independently binds `maxOutputTokens: 1`, still taking the first of the model's public ordered reasoning tiers.
- The fixed system `You are Forge connectivity probe.` and user `hi` are kept verbatim, changing no prompts, roles, model config or the user's saved selection.
- The full formal Model stream is consumed. A normal finish (including length hitting the output cap) counts as success, allowing empty body with only reasoning; a started response lacking finish, an error event, auth/parameter refusal or timeout still fails. No swallowing errors, no automatic higher-budget retry.
- Budgets of other auxiliary calls like Git and titling are unchanged. No new config, protocol, persistence or migration, no Provider special-casing.
- Some upstreams may reject 1 token or carry thinking budget constraints; report through the formal error boundary. No claim of supporting every vendor, no promise of shorter queue/first-response time.
- The formal Adapter's empty-response retry is reused: a non-stop ending with no body, no reasoning and no usage may retry once, the budget always 1; the general retry policy is not modified here. The E2E's single empty-body success case explicitly returns completion_tokens=1, distinct from a zero-usage empty response.

```text
settings page click -> existing Service/target Worker -> Core creates this Model
  -> lowest tier + 1 token -> original auth/signing/Adapter -> consume the full stream
                                                     |- normal finish -> success (empty body allowed)
                                                     `- error/no finish -> failure
```

The single policy lives at the Core connectivity test entry; desktop-local, remote Worker and phone shared-host reuse the existing call chain, changing no continuous/replayable, owner, workspace identity or executing Model.

## Acceptance

- Core: red-then-green verification of the fixed 1 token, the lowest reasoning tier, empty-body stop/length success, stream anomaly/missing-finish failure, unchanged prompt; the Git auxiliary budget assertion is kept.
- Adapter: all three protocols' final output budget fields are 1, and the existing fixed prompt/identity assertions are kept.
- E2E: extend pending `provider-connectivity-prompt.test.ts`; a real model row click, loopback returns empty-body length, UI shows success; 400 still shows failure; the final wire budget is 1, Personal/session selection unchanged. Isolated test only, no Air data changed and no real account request made.
- Run related tests, typecheck, lint and the architecture check in one batch, then review and commit; untested upstream compatibility is honestly recorded.

## Implementation and re-review record

- Branch `connectivity-one-token`. Production changed only the Core connectivity test entry, naming the constant 1, keeping the lowest tier; `auxiliaryModelOptions()`, prompts, stream end/error logic, config and protocol untouched.
- TDD: the old implementation's budget assertions failed 3 items; after the change Core + Adapter passed 26/26. Regression assertions added for empty-body stop/length success and Git still at 5,000; the original stream-throw, error event and no-finish failure assertions keep passing.
- Three final fields verified: Anthropic `max_tokens=1`, Chat `max_completion_tokens=1`, Responses `max_output_tokens=1`; SDK parameter names are not treated as protocol-universal fields. The reasoning-fallback E2E's old 5,000 assertion was updated in sync.
- `pnpm typecheck`, Core typecheck, Desktop `typecheck:e2e`, format check and `git diff --check` passed; root lint 0 errors / 42 pre-existing warnings; architecture 0 violations.
- Desktop E2E used a fresh build; the first run `desktop-e2e-20260912-175609-167` exited while creating the WebDriver session, tests never executed. Local compat launch with X11 enabled/GPU disabled plus log diagnosis still failed; launching the same Electron directly from an isolated directory reproduced SIGTRAP (exit code 133), unattributed, not counted as this feature's failure and not claimed as E2E passed. The Pro SSH command exited 1 with no output after auth, so the re-run never happened.
- Per the repo's "commit only after interactive E2E passes" rule, it was not committed yet; it closes once an available desktop environment runs the updated pending cases. No Air config changed, no probe sent to a real account; real vendor compatibility with 1 token is still untested.

## 2026-09-15 supplementary acceptance

- The desktop environment blocker above is cleared: the Pro isolated repo rebuilt Electron and CLI, the two pending specs passed together (2/2), run: `desktop-e2e-20260915073727784-p67110-e4267aabc5aa16a0`. Artifacts are in the matching run directory under Pro `/Users/dev/Desktop/projects/Z.AI/todo151-pro.hGJ5yI/repo/packages/desktop/.e2e-artifacts/`.
- C91-04 verifies the real model row click, empty-body length success with usage 1, 400 failure, fixed Prompt and wire budget, unchanged config/selection. Todo95 verifies that after the UI adds a model with only the high tier, the formal request uses high with budget 1.
- The first-round failures were all located: the usage-less fixture triggered the existing empty-response retry; old Todo95 cases still relied on the smart toggle/tier being in the basic area and on the old default of unknown models having only disabled. Only the fixture and real UI actions were fixed; general retry, product layout and model default rules were not modified.
- Core + Adapter 26/26, Service + UI target routing 8/8 passed; root typecheck, Core typecheck and Desktop typecheck:e2e passed; lint 0 errors / 42 pre-existing warnings, architecture 0 violations, format and diff checks passed.
- Re-review: the product change is still only the Core probe budget binding; Git and other auxiliary budgets unchanged, and Prompt, auth, signing, stream error semantics, config and persistence all unchanged. Phone/remote were not re-tested on real devices; real upstream limits on 1 token are untested, so no claim that every vendor is compatible.
