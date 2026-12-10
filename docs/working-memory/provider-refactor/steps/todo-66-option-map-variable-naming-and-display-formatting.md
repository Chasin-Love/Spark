# Todo 66: Option Map Variable Naming and Display Formatting Wrap-up

> Status: completed
>
> 2026-09-09 addendum: Todo95 later introduced some single-line formatting regressions, fixed by [Todo98](todo-98-builtin-option-map-formatting-regression.md); the current writing guideline is in [Option Map Writing Style](../design/model/option-map-writing-style.md), and simple ternaries stay on the same line. The examples below are historical implementation records, and restoring the repeated branches that were simplified is not required.
>
> Date: 2026-09-02
>
> Prerequisite: Todo 54 has wrapped the request Option mapping into the `map` of the Option Spec; Todo 60 has fixed the completeness of Reasoning Options and the GUI editing boundary. This Todo only improves the naming and readability of Map expressions, and does not change the responsibilities of Option, Model Config, Adapter or request parameters.

## 1. Goals

Complete two small-scope wrap-ups:

1. Option Map no longer uses the vaguely meaning generic variable `value`, and uses the formal name of the owning Option instead;
2. The line breaks and indentation of the Built-in Option Map follow the reading experience in the settings page GUI, and readability is no longer sacrificed to keep the config file content on a single line.

```text
optionSpecs.<optionName>.map
              |
              v
expression variable name = <optionName>
              |
              v
compiled into the JSON Merge Patch of this request
```

## 2. Variable Naming

Current form:

```ts
value == "high"
  ? { "reasoning_effort": "high" }
  : { "reasoning_effort": "max" }
```

Target form:

```ts
reasoningLevel == "high"
  ? { "reasoning_effort": "high" }
  : { "reasoning_effort": "max" }
```

Concrete mapping:

```text
optionSpecs.reasoningLevel.map
└─ variable: reasoningLevel

optionSpecs.maxOutputTokens.map
└─ variable: maxOutputTokens
```

Rules:

- The variable name takes the formal field name of the owning Option directly, with the same case;
- Each Map consumes only its own Option value and does not expose other Options on the side;
- Delete the `value` variable, with no alias, compatible read or dual syntax kept;
- No migrator is added for unreleased config;
- The output of the Map is still the JSON Merge Patch used by the current request, and the responsibility does not change.

## 3. Built-in Map Formatting

The string content of the Built-in Map should first guarantee readability in the settings page text box.

Complex conditions and nested objects use line breaks and indentation, for example:

```ts
reasoningLevel == "low"
  ? {
      "thinking": {
        "type": "adaptive"
      },
      "output_config": {
        "effort": "low"
      }
    }
  : {
      "thinking": {
        "type": "adaptive"
      },
      "output_config": {
        "effort": "max"
      }
    }
```

Simple expressions may stay on one line:

```ts
{ "max_tokens": maxOutputTokens }
```

Formatting principles:

- Use uniform two-space indentation;
- Complex condition branches go on separate lines;
- Multi-level objects are expanded, avoiding very long lines in the GUI;
- Simple Maps are not mechanically expanded;
- Newline escapes are allowed in `forge-builtin.json`, and how compact the physical file is is not a goal;
- The GUI keeps showing the line breaks and indentation in the string as they are, without adding a second formatting result;
- Personal Maps are not forcibly auto-reformatted, to avoid accidentally rewriting user input on save.

## 4. Implementation Scope

1. Modify the Option Map compile environment so the variable name comes from the owning Option name;
2. Update the Schema, types and the notes in the current Design that still write the variable as `value`;
3. Switch all `value` references in the Built-in Config to the corresponding Option name;
4. Tidy the line breaks and indentation of the longer Reasoning Maps in Built-in;
5. Keep the simple Max Output Map as a compact single line;
6. Update the GUI placeholder/value related tests, proving the format is kept in the text box;
7. Delete constants, test fixtures and error messages that served only the old `value` name.

## 5. Test Boundary

This round does not do a full equivalence test that executes each Built-in Map before and after migration and compares field by field. Variable replacement and formatting are deterministic changes, and no one-off, high-maintenance migration proof framework is built.

Only the necessary evidence is kept:

- The compiler accepts the owning Option name;
- The compiler rejects the old `value`;
- `reasoningLevel` and `maxOutputTokens` each have representative Map compile and request Patch tests;
- The Built-in Config passes the formal Schema and Map compile checks;
- The settings page keeps the line breaks and indentation of the Built-in Map;
- The original formatting of a Personal Map is not automatically rewritten on read or save;
- `pnpm typecheck`, `pnpm lint`, the related unit tests and `git diff --check` pass.

## 6. Non-Goals

- No change to the field structure of the Option Spec;
- No change to the Reasoning level order;
- No change to the capability cap semantics of `maxOutputTokens.max`;
- No new Map DSL, Formatter Service or versioned expression protocol;
- An Option Map is not allowed to read other Options;
- No redesign of the Model settings dialog;
- No compatibility layer for the unreleased `value` syntax.

## 7. Completion Criteria

- The generic Option Map variable `value` is no longer used in formal code, Built-in Config, tests and the current Design;
- The `reasoningLevel` Map uses `reasoningLevel`, and the `maxOutputTokens` Map uses `maxOutputTokens`;
- Complex Built-in Maps have clear line breaks and indentation in the GUI;
- Simple Maps stay concise, and Personal Maps are not auto-reformatted;
- No new compatibility branch, second Map expression or excessive full-equivalence test infrastructure is added.

## 8. Implementation and Acceptance Record

- The compiler now injects a unique variable name by the owning Option and includes the variable name in the compile cache key; the same expression cannot bypass another Option's variable boundary through the cache.
- The Schema, completeness validation, Built-in Config, CLI/Service/UI test fixtures and the current Design are unified to `reasoningLevel` / `maxOutputTokens`; the old `value` remains only in rejection tests and historical records.
- The complex Reasoning Map in Built-in is changed to a two-space multi-line format, the simple Max Output Map stays single-line; no new formatting step was added to Personal Maps.
- The assertion in Provider Node that locked single-line whitespace is changed to verify the variable and mapping content, to avoid taking display formatting as a runtime contract.

Verification results:

- `@spark/model-option-map`：26 tests passed；typecheck passed。
- `@spark/provider`：167 tests passed；typecheck passed。
- `@spark/provider-node`：47 tests passed；typecheck passed。
- CLI Adapter targeted: 54 tests passed.
- CLI Bootstrap Registry/Model targeted: 83 tests passed.
- UI, Services, Server targeted: 144 tests passed; UI default config display added cases 11 tests passed.
- `git diff --check` passed。
