# Todo 147: Builtin Config Simplification and Default Baseline Adjustment

> Status: F01–F03 implemented and verified on 2026-10-14.
> Date: 2026-09-15.
> This document first records user feedback; on 2026-10-14 implementation from the latest staging and an MR were approved.

## Goal

Keep the existing Provider / Model layering and ordered overlays while making Builtin Config easier to maintain. Adopt the user-confirmed closed-model-set assumption and the mainstream default baseline, deleting special rules that are no longer needed.

Related: [current design](../design-v2/design.md), [Todo76 layering and matching](./todo-76-builtin-provider-config-layering-and-site-rules.md), [Todo138 generic reasoning fallback](./todo-138-reasoning-level-ui-and-api-defaults.md).

## Confirmed Feedback

### F01: Model Matching Uses Simple Prefix/Suffix Wildcards

- Model / Model + API rules are considered against a finite, closed maintained model set; no complex boundary regexes for infinitely unknown models.
- Rules for models of the same kind may be simplified to `.*deepseek-flash.*`, without requiring extra suffix-separator groups.
- Generic model rules come first, then more specific, longer-suffix variant rules; rely on the existing per-field overlay to cover the differences.
- Order is written explicitly by the config maintainer and the parser still executes in array order; no sort-by-length or "most similar model" algorithm is added.
- Regex special characters in literals must still be escaped correctly, e.g. the dot in a model version; simplification is not canceling all escaping.
- This principle only applies to Model / Model + API matching; it does not relax Site URL, nor change the exact identity matching of Template / Provider + Model.

```text
generic model rules → more specific model rules → more specific variant rules
                  later layers only override explicitly declared fields
```

### F02: Delete the Two Model Rules the User Pointed Out

Location: `config/provider/forge-builtin.json`'s `config.modelConfigRules.modelRules`.

1. Delete the rule matching `.*\\[1m\\]` that only sets `properties.contextWindow = 1000000`.
2. Delete the rule matching `.*(?:ox-alpha|glm-x-preview-f|x-preview-f-free).*` that only sets `optionSpecs.maxOutputTokens.max = 128000`.

The deletion scope is exactly the two complete Model rules above. The same aliases still have reasoning tiers and request mappings at the Model + API layer; this feedback does not ask to delete those rules too, nor template members or user-saved model IDs.

### F03: Raise the Generic Default context / output Baseline

Modify the first generic Model rule with `modelMatch: ".*"`:

| Config field                      | Current  | Confirmed target |
| --------------------------------- | -------- | ------------ |
| `properties.contextWindow`        | `200000` | `1000000`    |
| `optionSpecs.maxOutputTokens.max` | `32000`  | `128000`     |

- Per the user's ruling this time, these two values serve as the mainstream default baseline.
- Here output means the Model Config maximum output cap; no "default 128000 output per request" policy is added, and no second set of request defaults.
- Later dedicated model, protocol, site and personal rules still override in the original order; explicitly declared caps of all models are not forced to the same number.
- Generic reasoning tiers, media capabilities and other unmentioned fields keep their current semantics.

## Implementation Checklist

- [x] Keep appending user feedback and clarify the actually executed scope this time; unconfirmed review suggestions are not automatically added to the implementation.
- [x] Before implementation, sync the corresponding matching principles and default-baseline description in the current design.
- [x] Add regressions first: the generic baseline is 1000000 / 128000, the two rules above do not exist, and specific models still override the generic baseline.
- [x] Use differing base models and variants to verify write order and per-field inheritance; do not merely assert the regex strings got shorter.
- [x] Modify the config and re-check all affected rule ordering, effective capabilities and option mappings; keep existing Personal overrides and exact model identities.
- [x] Update tests that depended on the old 200000 / 32000 generic baseline; distinguish unknown-model fallback from explicit values of specific models.
- [x] Run the related config-parsing and request-mapping tests and the checks the repo requires; add interaction verification per actual UI impact.
- [x] At release time bump the builtin revision per the then-latest version along the existing release chain; do not change the revision early during the feedback phase.

## Feedback Boundary

This Todo does not automatically take on all suggestions from the earlier review. Maintenance-list completion, reasoning-off naming, the highest-tier selection strategy and other topics must be recorded separately per later user feedback; opinions still under discussion are not treated as implementation rulings.

## Records

- 2026-09-15: created the feedback Todo; recorded F01 loose matching, F02 deleting two special Model rules, F03 adjusting the generic baseline. Docs only; the config kept its original values.

## This Implementation and Compatibility Boundaries

- Builtin revision 31 → 32, production and test configs in sync. Model rules 84 → 82; Model + API, Site, template members and exact-identity counts are unchanged.
- Removed duplicate declarations that inherit the generic capacity; explicit smaller capacities and necessary overrides from intermediate family rules are kept.
- GLM-4.7 FlashX sits after Flash; GLM-4.6's Messages rule keeps `(?!v)`, so the simplified text mapping does not override vision models.
- Old disabled-tier recovery once located its source by matcher string; after simplification it must recognize both the original and new matchers; recovery eligibility is still judged by the original matcher, without widening the historical alias scope or writing migration data.
- Historical request-mapping fixtures only sync the matcher-locating strings; the request map and expected results are unchanged. Unknown suffixes now inherit same-family capabilities per the confirmed loose rules.
- The settings page keeps showing inherited capacity, and saving a thinking tier must not write a Personal capacity override along the way. The output cap does not change explicit request token counts.

## Verification Record (2026-10-14)

- Ran the new regressions first to confirm the old config fails, then modified the config; the full Provider / Provider Node unit tests pass: 52 files, 550 tests.
- 242 template entries × 3 APIs × 2 site kinds, 1452 resolution combinations in total: after excluding this round's explicitly required default-value adjustments and the two rule deletions, no other result differences. This enumeration covers the maintenance catalog and does not guarantee equivalence for arbitrary unknown models.
- Whole-repo typecheck, lint and architecture checks pass; the production/test config sync check passes.
- Synced with the latest staging; Linux desktop `provider-reasoning-fallback.test.ts` passes, using an explicit common replay fixture and an in-case local HTTP service, confirming inherited-capacity display, sparse saving and real Model request budgets. Windows/macOS, phone Web and the full theme/language matrix were not run.
- Verification environment note: the whole-repo typecheck outputs to desktop/out and cannot run in parallel with desktop packaging writes; the final interaction verification was rebuilt completely after typecheck finished.
