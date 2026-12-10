# Todo 60: Full Reasoning Option coverage and Mapping editor closeout

> Verification ownership update (2026-09-09): this document's remaining untested/failed/manual-promotion items are handed over to [Todo102](todo-102-verification-debt-closeout.md), closing the independent verification schedule in this document; historical evidence is kept, and the handover does not mean tests passed.

> Status: completed (real Desktop E2E run blocked by the graphical environment)
>
> Date: 2026-09-02
>
> Prerequisites: Todo 54 moved the shared Option mapping into the Option Spec itself; Todo 58 deleted Option `default` and fixed Reasoning `values` to run from low to high. This Todo overrides the old conclusion in Todo 58 that "Reasoning Spec is optional and Mapping is not open to editing".

## 1. Goal

Every complete Effective Model Config must declare `reasoningLevel` and `maxOutputTokens`. Reasoning is no longer an optional capability; a model that does not support reasoning uniformly expresses it with the single `disabled` level and an empty Request Body Patch.

```text
Effective Model Config
├─ reasoningLevel
│  ├─ type = enum
│  ├─ values = 非空、从低到高
│  └─ map = 可编译的 Request Body Patch 表达式
└─ maxOutputTokens
   ├─ type = limit
   ├─ max = 正整数
   └─ map = 可编译的 Request Body Patch 表达式
```

Canonical representation of a no-reasoning model:

```json
{
  "reasoningLevel": {
    "type": "enum",
    "values": ["disabled"],
    "map": "{}"
  }
}
```

`"{}"` means producing an empty JSON Merge Patch. An empty string is not a valid Mapping, and no special parsing branch is added for it.

## 2. Execution value contract

A complete Model Selection / Active Model must carry a concrete `reasoningLevel`. The Option in a Model Request can still be omitted as a single-call override, but the merged result must be complete before entering the Executor.

```text
普通选择确实缺省
└─ reasoningLevel = values.at(-1)

Title / Goal / Git Commit / Memory / Connectivity / WebSearch / WebFetch /
Read Session Context 等辅助调用
├─ reasoningLevel = values[0]
└─ maxOutputTokens = min(5000, optionSpecs.maxOutputTokens.max)
```

Auxiliary calls must not guess capabilities from names such as `off`, `disabled`, `nothink`, and must not keep a normal branch with `reasoningLevel === undefined`. A missing Reasoning Spec means the Effective Model Config is incomplete, and the model must not enter the Registry.

Compact and Repo Wiki are not low-cost auxiliary calls here: Compact continues the Active Model frozen for this turn; Repo Wiki
uses the Model Selection the user explicitly chose for that generation task. Neither can be silently rewritten by the auxiliary call rules.

## 3. Retiring the fixed Thinking Budget

All fixed `thinking.budget_tokens` / `budgetTokens` mappings in the Built-in Model Config Rules are removed. A fixed Token Budget is old protocol usage and is no longer the means of implementing a Reasoning level.

- Keep fields the protocol truly supports, such as `thinking.type`, `reasoning_effort`, `output_config.effort`;
- Levels that are unsupported or need no request parameter use `map: "{}"`;
- Delete fixed budget value Fixtures, request snapshots and current design text that still interprets levels as a fixed budget; Telemetry may keep recording
  the thinking budget actually returned in server responses, but must not treat it as local config or an expected request value;
- Delete combined conversion or validation that existed only to coordinate thinking budget with max output;
- Do not restore hardcoded budgets or reasoning effort by model ID.

Historical research material may keep the facts of its time, but the current Design, Built-in, tests and production implementation must use the new contract.

## 4. Config and Registry

- Rule Input / Personal Model Config remain sparse leaf Overlays, allowing overrides of only the fields explicitly provided among `type/values/map/max`;
- `optionSpecs.reasoningLevel` and `optionSpecs.maxOutputTokens` of the Effective Model Config are both required and complete;
- Resolver, Settings View, Registry DTO, cross-process protocol and Active Model no longer declare the Reasoning Spec optional;
- Registry completeness tests cover missing Reasoning, empty values, missing map, invalid map;
- The Built-in generic rule provides a complete no-reasoning baseline, and specific model/API Rules override only their real differences;
- Personal Overlay `null`, JSON round-trip and leaf override semantics stay as they are.

## 5. Settings page

The Reasoning editing area is always shown, and is not hidden because the current Effective Spec is missing or has only one level:

```text
推理档位（从低到高）

[ disabled ] [ low ] [ high ] [＋]

推理参数 Mapping
┌──────────────────────────────────────────┐
│ Personal map 是 value                    │
│ Inherited map 是 placeholder             │
└──────────────────────────────────────────┘
```

### 5.1 Level editing

- `＋` is always shown;
- Chips support add, rename, delete, drag reorder and keyboard operation;
- Keep at least one non-empty, non-duplicate value; the last value cannot be deleted to empty;
- The sorted result is the `values` from low to high;
- The UI does not infer lowest, highest or off semantics from strings;
- When unmodified, Effective values are not copied into the Personal Rule; after modification only the Personal `values` leaf is written;
- "Restore all defaults" clears the Personal `values` and `map` Overlays.

### 5.2 Mapping text box

- Use the background, border, radius and focus style of an ordinary technical text box, with no extra outer Card;
- Fixed height, monospace font, internal scrolling;
- `value = personal reasoning map ?? ""`；
- `placeholder = inherited reasoning map ?? effective baseline map`；
- Clearing the entered content means deleting the Personal `map` Overlay and restoring inheritance;
- Turn off spellcheck, autocorrect, autocapitalize and autocomplete;
- On save validate that the Effective map is non-empty and compilable; errors go to the dialog's existing unified feedback banner;
- Desktop, Web and mobile share the behavior; narrow screens wrap naturally and produce no horizontal page scroll.

## 6. Test plan

Write failing tests first, then implement:

1. Config / Schema: Reasoning Spec is required in the Effective Config; the no-reasoning baseline `disabled + {}` is valid; Overlay, `null`, round-trip do not regress.
2. Resolver / Registry: missing Reasoning, empty values, missing map or invalid map do not enter the Registry; a complete Spec enters the Active Model as-is.
3. Selection / Runtime: ordinary default takes the last item; auxiliary calls uniformly take the first item and use `min(5000,max)`; no normal Reasoning undefined branch exists.
4. Built-in: every model resolves a complete Reasoning/Max Output Spec; the official JSON contains no `budget_tokens`; the Option Map dry-runs all levels.
5. UI unit: `＋` is shown regardless of the current level count; Mapping's Personal value / Inherited placeholder are correct; clearing restores inheritance; saving forms a sparse Overlay; an invalid Mapping shows the unified error banner.
6. UI E2E: add a Personal model, edit/reorder levels, override Mapping, restore defaults, cancel does not submit; cover desktop and narrow-screen layouts.
7. Regression: Option selection is consistent across Title, Goal, Git Commit, Memory, Connectivity, ordinary Session, Automation, Repo Wiki and Subagent.

Finally run the affected packages' unit tests/typecheck, root `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, format checks and the relevant Desktop E2E. When the graphical environment is unavailable, un-run items must be recorded explicitly and not disguised as passed.

## 7. Completion criteria

- No optional Reasoning Spec exists in the production domain;
- No fixed thinking budget exists in Built-in or official request Mappings;
- All auxiliary calls use the same `values[0] + min(5000,max)` rule, with no differing fallbacks copied;
- The settings page can edit levels and Mapping from the existing baseline, and `＋` is always visible;
- Personal Mapping uses the existing Overlay interaction of value / inherited placeholder;
- No new Reasoning Policy, Budget Resolver, Capability DTO or concrete-model runtime hardcode is added;
- Targeted and full verification pass and a Conventional Commit is made.

## 8. Implementation results

- The Effective Model Config, Registry, Active Model creation and Adapter execution boundaries now uniformly require complete
  `reasoningLevel` and `maxOutputTokens`; old Selections are filled to the highest level only at the Host initial selection boundary.
- The Built-in generic rule provides the `disabled + {}` baseline; all current Built-in Reasoning Mappings have had fixed
  `thinking.budget_tokens` removed.
- Added the single auxiliary Model Options helper; Title, Goal, Git Commit, Memory, Connectivity, WebSearch,
  WebFetch and Read Session Context uniformly use `values[0] + min(5000,max)`.
- The settings page always shows the Reasoning level editor and the add button, and adds a fixed-height Mapping text box; Personal Mapping
  uses value, inherited values use placeholder, and clearing deletes the Personal `map` leaf.
- Fixed the problem where an invalid reasoning level in a Subagent history selection directly overrode the current Model Spec; it is now uniformly validated against the current
  Model Spec and falls back to the highest level.

### Verification record

- `pnpm typecheck`: passed.
- `pnpm lint`: passed, 34 existing repo warnings, 0 errors.
- `pnpm test:unit`: 12,809 passed, 25 skipped; the only failing
  `componentCache` symlink archive case passed 6/6 when rerun alone, confirmed as parallel-environment flakiness.
- `pnpm --filter @spark/desktop typecheck:e2e`: passed.
- `settings-ui-polish.test.ts`: production build succeeded, but this Linux has no `DISPLAY` and no `xvfb-run`,
  the Chrome session exited before creation; this environment failure is not recorded as a functional pass.
