# Todo 41: Built-in Provider Flagship Models and Properties Refresh

> Status: completed
>
> Evidence: [`builtin-provider-model-evidence-2026-08.md`](../research/builtin-provider-model-evidence-2026-08.md)
>
> Later correction: this Todo's then-judgment about MiniMax M3 - "official Endpoint unconfirmed, default off" - has been overturned by the current official model-calling
> docs; the final conclusion and revision 4 are in [`Todo 43`](./todo-43-models-api-evidence-and-minimax-m3-correction.md).

## 1. Goal

Based on vendors' official sites as of 2026-08, search findings and confirmed Spark product facts, upgrade
`config/provider/forge-builtin.json` to revision 3: fill in current flagship/unique models, correct established capabilities, use
Provider-Model Exact Rules to express default enabled, and align Provider members' physical order with the enabled area.

This round accepts conservative but imperfect results; unverified guesses are not written as enabled. Follow-up calibration continues with the independent model verification API.

## 2. Impact Brief

### 2.1 Change Classification

- `option-source`: Built-in Provider Map and Built-in Model Config Rules.
- `draft-default`: the Effective Model default facts seen when adding/editing a model on the settings page.
- `validation`: Registry integrity, Adapter compatibility and media/request capability checks.
- `persistence`: the published revision changes; the Personal Overlay's storage structure is unchanged.

### 2.2 State and Execution Chain

```text
Built-in revision 3
├─ Provider members / initial order
└─ Model Config Rules / exact enabled
              |
              v
Account Overlay
              |
              v
Personal Overlay
              |
              v
Effective Provider + Effective Model Config
              |
              v
Registry -> Active Model -> Adapter
```

Does not change Session Selection, queues, Compact, Memory, Subagent, Desktop continuous, Mobile replayable or
workspace identity. The Active Model still freezes the Effective Model Config from its creation this round.

### 2.3 Main Implementation Seeds

- `config/provider/forge-builtin.json`
- `packages/provider-node/test/forge-builtin-integrity.test.ts`
- `docs/working-memory/provider-refactor/design/registry/forge-builtin-provider-config.md`
- `docs/working-memory/provider-refactor/research/account-provider-and-builtin-config-review.md`

The current environment has no callable codegraph tool; this round substitutes the formal Config, Resolver integrity tests, the Feature Graph's existing
`capability.provider-registry` invariants and an `rg` reference audit. Nothing needing a change of state ownership or async chains was found.

## 3. Decisions

1. The plain Account API's `glm-5.3` stays Text-only; not erroring is not vision evidence.
2. The Plan Provider keeps providing Image/Video for actual members through a Provider-scoped Match Rule.
3. Individual/Team gain `GLM-5.3`, with the fixed order 5.3, 5.3 Flash, 5.2, 5-Turbo.
4. Start members are still constrained by the Account upstream and are not statically expanded this round.
5. Add Kimi K2.7 Code, Qwen 3.8 Max/Flash; fill in MiMo v2.5 Audio static facts.
6. MiniMax M3 was then treated as an unconfirmed candidate and defaulted off; that historical judgment has been corrected by Todo 43 and is no longer the current maintenance basis.
7. Default enabled uses the existing `provider-model` Exact Rule; no new priority, sorter or third Rule kind.
8. Renaming `supportsStructuredOutput` belongs to Todo 39; this round only conservatively fixes facts per "strict JSON Schema" semantics, without mixing in field migration.

## 4. Tests First

First extend the real Built-in integrity tests so revision 2 fails:

- the revision is 3;
- the four Individual/Team Providers' member order and Plan Image/Video;
- the plain API's 5.3 Text-only, 5.3 Flash Image/Video;
- each vendor's flagship members exist, with key context/max output/media properties correct;
- each Provider's enabled models form a continuous prefix in `builtinModelIds`;
- superseded/alias/unproven candidates default disabled;
- every Built-in member gets its enabled explicitly from that Provider's Exact Rule;
- after the Resolver fills in access material there are still zero issues, and Registry member order matches the file.

Then minimally modify the Built-in Config to make the tests pass. No modelId/Provider ID hardcode may be added to production code.

## 5. Verification and Acceptance

1. `pnpm --filter @spark/provider-node test`
2. `pnpm --filter @spark/provider-node typecheck`
3. `pnpm --filter @spark/provider test` and typecheck
4. `pnpm typecheck`
5. `pnpm lint`
6. Related format checks, `git diff --check`
7. Search confirms no stale remote model facts, no runtime modelId hardcode and no second capability DTO.

This round has no UI interaction code changes, so no new Desktop E2E; the settings page and selectors read revision 3 through the existing Registry projection,
with only invariant regression. The commit only stages Todo 41, the evidence/design docs, the Built-in Config and corresponding tests, keeping other task changes in the working tree.

## 6. Implementation Record

- The Built-in Config has been upgraded to revision 3: 21 Providers, 131 Match Rules, 179 Provider-Model Exact Rules.
- Individual/Team gained GLM-5.3; the plain Account API and Plan vision facts are separated.
- Kimi K2.7 Code, Qwen 3.8 Max/Flash were added, and MiMo v2.5 Audio static facts were filled in.
- Old DeepSeek/Qwen rules no longer pass JSON Object off as strict Schema; DeepSeek's official Responses Endpoint was promoted separately.
- All Built-in members have a unique Exact enabled, and enabled members form a continuous prefix of `builtinModelIds`.
- Verification passes: Provider/Provider Node targeted tests and typecheck, Provider Runtime tests, root typecheck, root lint
  (only pre-existing repo warnings), full unit (1492 files passed, 12730 tests passed).
