# Bugfix 08: Auxiliary Model Calls Uniformly Use the Lowest Reasoning Tier

> Status: complete
>
> Date: 2026-08-28
>
> Source: GLM-5.3 Flash carried no public Reasoning tier when generating titles

## 1. Problem

Session title, Goal title, Git Commit Message, Memory Recall Selector and the Provider connection test are all short,
low-cost auxiliary model calls.
These entries currently share no "low-cost Reasoning" semantics; instead each uses `reasoningMode: "disabled"` to look for
a `disabled`, `off`, `nothink` or `none` Mapping.

This creates two problems:

- A model that does not allow turning Reasoning off but publishes `low / high / max` (for example GLM-5.3) ends up carrying no Reasoning
  Mapping at all, and the title request is inconsistent with the model's published capabilities;
- The business code expresses "lowest cost", but the implementation expresses it as "force off", and relies on guessing Provider-specific tier names.

## 2. Correct Semantics

The `values` of the Reasoning Enum are an ordered list, sorted by reasoning strength from low to high:

```text
reasoningLevel.values[0]             the lowest published tier
reasoningLevel.values[1..n]          progressively higher
reasoningLevel.default               the default tier for ordinary requests (need not be the lowest)
```

"Lowest tier" is not the same as "off":

- when a model publishes `off / low / high`, the lowest tier is `off`;
- when a model publishes only `low / high / max`, the lowest tier is `low`;
- when a model has no Reasoning Option Spec, no tier is synthesized or guessed.

Ordinary conversation, Compact, Subagent, Repo Wiki and the like still use the user's explicit choice or `default`. This Bugfix only changes the entries explicitly declared as auxiliary low-cost requests.

## 3. Unified Execution Chain

```text
auxiliary call reads Model.optionSpecs
                    |
                    v
          reasoningLevel.values[0]
                    |
                    v
      Model.bind / ModelRequest.reasoningLevel
                    |
                    v
          normal reasoningMapping / Adapter
```

- Titles and Git Commit Message bind `values[0]` directly on the created Model;
- Memory Recall passes `reasoningLevel: values[0]` directly in the single Request;
- The Provider connection test binds `values[0]` directly on the formal Model, and keeps sending the request through the same Registry, ModelFactory,
  runtime headers and Adapter chain;
- Delete `reasoningMode: "disabled"` and the hidden off-Mapping scan it used to pick the auxiliary tier;
- Add no Policy, Resolver, Factory Input or Request Option; the Adapter only consumes the normal `reasoningLevel`;
- The Active Model stays immutable, and a single Memory Recall request cannot modify its `options`.

## 4. Scope of Impact

| Entry | New behavior |
| ---------------------- | ------------------------------------------------------------------------------------- |
| Session Title | Create an auxiliary Model using the lowest published Reasoning tier |
| Goal Title | Shares the same implementation as Session Title |
| Git Commit Message | Regardless of the session's current tier, the auxiliary Model uses the lowest published tier |
| Memory Recall Selector | A single request uses the current Model's lowest published tier, the Active Model is unchanged; the total output budget inherits the Active Model |
| Provider connection test | Test the formal Model in the current Registry using the lowest published tier; no tier is synthesized without a Spec |

It does not change model selection, Session persistence, the Provider Registry, Account/Personal Overlay, ordinary-request defaults or desktop/phone recovery semantics.

## 5. Schema and Config Author Constraints

- The Provider Model Config Schema annotates `reasoningLevel.values` as "by reasoning strength from low to high";
- The TypeScript Contract, Provider Config Design, Model Contract and the Built-in author spec explain the ordering semantics in sync;
- The existing Reasoning values in the Built-in Config are sorted from lowest to highest, and `default` keeps its original value, so ordinary-request behavior is unchanged;
- The Schema only validates non-emptiness and that `default` belongs to `values`. Ordering correctness and avoiding duplicate values are the config publisher's responsibility; no elaborate validation is duplicated on the client.

## 6. Tests

Write the failing tests first, then implement:

- With a Reasoning Spec it takes `values[0]` directly; without a Spec no tier is synthesized;
- Session/Goal Title and Git Commit Message all bind `values[0]` on the created Model without changing the Selection;
- A single Memory Recall request uses the lowest tier, and the Active Model options stay unchanged;
- The Provider connection test binds `values[0]` when there is a Reasoning Spec, and does not bind without one;
- The Provider connection test keeps using Provider-neutral user messages and does not restore the Start Plan request body, the Provider ID
  branch or test-only auth;
- Memory Recall inherits the Active Model's total output budget, without the old assumption of "a fixed 256 after reasoning is off";
- The Adapter sends the lowest tier through the normal reasoning Mapping and no longer scans hidden off aliases;
- Built-in config review confirms the Reasoning values are sorted from low to high; the client does not maintain another known-tier or ordering check;
- The targeted tests of Core, Bootstrap, Adapters and Provider, plus root `typecheck` and `lint`, pass.

## 7. Completion Criteria

- All known auxiliary model entries have only one lowest-tier implementation;
- No new Reasoning Policy, Resolver, Factory Input or Request Option is added;
- Production code has no `reasoningMode`; auxiliary-tier selection does not call `resolveReasoningDisabledMappingKey`;
- The auxiliary requests of GLM-5.3/Flash use `low` instead of carrying no Reasoning parameter;
- Ordinary requests keep using the explicit choice or `reasoningLevel.default`;
- Docs, Schema, the Built-in ordering and tests consistently state that "Reasoning values are ordered".

## 8. Implementation and Verification Record

- The implementation reads directly in only three places: the shared Session/Goal Title chain, Git Commit Message and Memory Recall
  `optionSpecs.reasoningLevel.values[0]`；
- `reasoningMode`, the dedicated Model Request Options, the Factory Input and the internal Mapping selection entry were deleted, with no replacement abstraction added;
- The GLM-5.3/Flash completeness test confirms the published order is `low / high / max`, the ordinary default is still `max`, and the lowest tier maps to `low`;
- The targeted tests of Contracts, Adapters, Bootstrap, Core and Provider Node pass;
- Root `typecheck`, the typecheck of the affected CLI packages and `lint` pass;
- The full unit test run passes: 1491 test files passed, 1 skipped; 12720 tests passed, 25 skipped.
- The format check of the 26 modified files and `git diff --check` pass; the repo-wide `fmt:check` is still blocked by the existing Electron
  example HTML syntax and the `apps/spark-cli/tests/gb2312.js` read issue, and this change did not expand its scope to fix that.
- Todo 42 further removed the stale 256-Token fake parameter of Git Commit Message, the corresponding special ignore branch in Core, and
  the off-tier-name scan of Adapter Telemetry; Title, Git Commit and Recall without a Reasoning Spec all have direct tests.
- The 2026-08-30 re-check found the Provider connection test still missed the lowest-tier binding; this Bugfix brings it under the same direct
  `values[0]` rule. The unreproducible 3012 risk-control rejections after the Experience Plan activity ended were not changed into a Provider special case on a guess.
