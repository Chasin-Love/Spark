# Todo 42: Auxiliary Model Reasoning and Output Budget Semantics Closeout

> Status: completed
>
> Date: 2026-08-28
>
> Source: Review after Bugfix 08 completion
>
> Prerequisite: [`Bugfix 08: Auxiliary Model Calls Uniformly Use the Lowest Reasoning Level`](./bugfix-08-auxiliary-model-lowest-reasoning.md)

## 1. Background

Bugfix 08 already changed Session Title, Goal Title, Git Commit Message and Memory Recall from "guessing Reasoning off" to
using the first item of the current Model's public Reasoning levels. That direction is confirmed, but the post-completion Review still found three kinds of residue:

1. Git Commit Message upstream still declares `maxOutputTokens: 256`, while downstream actively ignores it because the lowest Reasoning may need generation budget;
2. Adapter Telemetry still scans strings like `disabled`, `off`, `nothink`, `none`, guessing whether a level means off;
3. Direct behavioral proof is missing for when a model has no Reasoning Option Spec at all.

These residues do not change the confirmed "lowest public level" main chain, but leave invalid parameters, implicit name semantics and test gaps, needing a separate closeout.

## 2. Adjudicated Semantics

### 2.1 Auxiliary Call Reasoning

```text
Model.optionSpecs.reasoningLevel
        |
        +-- exists --> use values[0]
        |
        `-- missing -> do not synthesize, do not send reasoningLevel
```

- `values` is ordered by semantic strength from low to high;
- The first item may be `off`, `nothink`, `low` or another public level;
- Runtime and Adapter do not infer "enabled" or "disabled" from level names;
- Normal requests keep using the user's explicit selection or the Model Config `default`.

### 2.2 Auxiliary Call Output Budget

```text
Auxiliary call
├─ Reasoning: lowest public level
└─ Max Output: inherits the current Model's effective budget
```

It no longer promises that the total generation budget of Recall or Git Commit Message does not exceed 256. Some models' lowest public level still requires Reasoning, and a fixed 256
may be insufficient for a legal request, so this round accepts auxiliary calls inheriting the current Model's effective output budget.

Upstream must not keep declaring a 256-token limit that downstream necessarily ignores; the interface, constants, tests and docs must express the same true semantics.

### 2.3 Telemetry

Telemetry only records the public `reasoningLevel` the request actually selected. It does not scan level names and does not additionally infer a unified enabled/disabled state.
If a cross-Provider on/off semantic is ever truly needed, it must be expressed by explicit Config facts; string guessing must not be restored.

## 3. Goals

1. Delete the dead 256-token parameter, constants, special ignore logic and corresponding old assertions in the Git Commit Message chain;
2. Let generic Workspace Generate Text keep handling the budget the caller actually provides per its formal contract, keeping no fake parameter for Git Commit Message;
3. Delete `resolveReasoningDisabledMappingKey` with all its exports, references and tests;
4. Delete Adapter Telemetry's name inference of `disabled`, `off`, `nothink`, `none`, recording only the accurate request level;
5. Clean up the design statement that "the hidden off Mapping is consumed by auxiliary calls"; the Reasoning Mapping is read exactly only by the actually selected public level;
6. Prove that with no Reasoning Option Spec, Title, Git Commit Message and Recall all synthesize no level and do not change the Active Model;
7. Keep Model Selection, Active Model freezing, Account/Personal Overlay, queue and persistence semantics unchanged.

## 4. Explicitly Out of Scope

- Not restoring the fixed 256-token limit for auxiliary calls;
- Not adding a Reasoning Policy, Resolver, DTO, Factory Input or request-specific Option;
- Not inferring Reasoning by Provider, Model ID, API Type or model name;
- Not changing the model parameters of normal chat, Compact, Subagent, Repo Wiki or Dream;
- Not enabling Semantic Recall, and not changing the existing adjudication that Off-Peak skips Extraction.

## 5. Test Goals

- Git Commit Message no longer sends the dead 256-token fake constraint, and inherits the Model's effective budget;
- Generic Workspace Generate Text still handles `maxOutputTokens` per the formal contract when the caller truly provides it;
- With a Reasoning Spec, the four kinds of auxiliary calls keep using `values[0]`;
- With no Reasoning Spec, Title, Git Commit Message and Recall produce no `reasoningLevel`;
- Active Model and Session Selection stay unchanged after all auxiliary calls;
- Adapter Provider Options are produced only by the exact `reasoningMapping[reasoningLevel]`;
- Telemetry no longer judges enabled/disabled through string aliases;
- The Built-in Reasoning values order integrity test keeps passing;
- Related Contracts, Adapters, Core, Services, Provider tests and typecheck, root lint pass.

## 6. Completion Criteria

- `resolveReasoningDisabledMappingKey` exists in neither production code nor the current Design;
- The Git Commit Message chain has no fake contract of "upstream passes 256, downstream ignores";
- All three kinds of no-Reasoning-Spec auxiliary calls have direct regression evidence;
- Auxiliary calls express only two true facts: the lowest public Reasoning level, and inheriting the current Model's output budget;
- Bugfix 08's implementation record matches the final code, no longer marking residue or behavior drift as completed.

## 7. Implementation Record

- Git Commit Message Services no longer declare a fixed `maxOutputTokens: 256`; generic Workspace Generate Text deleted
  the querySource special case; when the caller explicitly provides a budget it runs as usual, and when not, the current Model's effective Options carry the budget fact;
- `resolveReasoningDisabledMappingKey` deleted; Adapter Provider Options only read
  `reasoningMapping[reasoningLevel]`; Telemetry only records the actual request level, no longer synthesizing enabled/disabled;
- Test Model Factory gained a "no Reasoning Spec" test capability; the shared Session/Goal Title chain, Git Commit Message
  and Memory Recall all prove no Reasoning synthesis, and Active Model/Selection are not modified;
- Services, Core, Adapters targeted tests: 93 passed total; Provider full: 151 passed; root typecheck and CLI
  Contracts/Adapters/Core typecheck passed; root lint is 0 errors (keeping 33 pre-existing warnings unrelated to this change);
- Core full: 2109 passed; remaining failures come from the pre-existing absolute-path conformance fixture, CUA, I/O/module boundary and
  stream-recovery baselines; Adapters full: 1370 passed, the only failure being an unrelated and separately reproducible process-group cleanup test.
