# Model Option Map and Raw Request Body

> Status: current effective design
>
> Last updated: 2026-09-02

## Goal

`reasoningLevel` and `maxOutputTokens` are Spark's public Model Options. Each Option Spec declares both the
value domain and its mapping into the target API raw JSON Request Body:

```ts
interface EnumOptionSpec {
  type: "enum";
  /** Ordered by semantic strength from low to high; values[0] is the lowest public tier. */
  values: readonly string[];
  map: string;
}

interface LimitOptionSpec {
  type: "limit";
  max: number;
  map: string;
}
```

`map` is a restricted CEL expression. The only variable it may read shares its name with the owning Option: `reasoningLevel.map` reads
`reasoningLevel`, and `maxOutputTokens.map` reads `maxOutputTokens`. The expression returns an RFC 7396
JSON Merge Patch Object. Config, Registry, Active Model and Runtime share the same field names and facts; no more
`reasoningMapping`, AI SDK `providerOptions` mapping or output-budget compatibility DTO.

## The Only Execution Chain

```text
Effective Model Config
        |
        | complete optionSpecs
        v
ModelFactory creates the Active Model
        |
        | compile each map once
        v
Model.bind / ModelRequest options
        |
        | bound < request; must be complete before entering the Executor
        v
Effective Request Option values
        |
        | reasoningLevel, then maxOutputTokens
        v
ordered JSON Merge Patches
        |
        v
the raw JSON Body with AI SDK protocol serialization and Schema compatibility done
        |
        | apply Patch and record Model IO
        v
business Header / dynamic auth / request security check / network send
```

The Map must be applied after the AI SDK and protocol compatibility layer have formed the final JSON Body, and before the dynamic request security check. `generateText()` and
`streamText()` share the same executor; Model IO captures the request body actually sent after the Patch. Runtime no longer passes
the AI SDK standard `maxOutputTokens` or reasoning namespace alongside, or a second request-field authority would form.

## Restricted CEL

The only implementation lives in the pure TypeScript package `@spark/model-option-map`, shared by Provider Config validation and the CLI Adapter.
The implementation is fixed as tokenizer, parser, AST evaluator; `eval`, `Function` or dynamic code execution is forbidden.

Supported:

```text
the same-named variable of the owning Option (`reasoningLevel` or `maxOutputTokens`)
string / number / boolean / null
object / array literal
== != < <= > >=
+ - * / %
&& || !
condition ? whenTrue : whenFalse
parentheses
```

Each Map only exposes its own same-named variable; the legacy generic variable `value` is not supported. No functions, methods, member access, macros,
comprehension, other Options, Provider/Model/credential objects, time, random numbers or
any IO. Numbers uniformly use JavaScript `number`; arithmetic, comparison, division and modulo follow JavaScript numeric semantics; this restricted
expression does not implement CEL's `int` / `double` type distinction or integer division. Numeric inputs and computation results must be safely representable as finite JSON
numbers; a Map must finally return a JSON Object.

## Overlay and Completeness

`optionSpecs.reasoningLevel` and `optionSpecs.maxOutputTokens` in Rule Input are both nestable sparse Overlays;
`type`, value domain, max and map can each be inherited, overridden or cleared with `null`. Effective Model Config must yield a
complete Option Spec:

- `maxOutputTokens` must have a legal `type/max/map`;
- `reasoningLevel` must have a legal `type/values/map`;
- `reasoningLevel.values` is non-empty, has no blank or duplicate entries, and is ordered by semantic strength from low to high; the client does not guess semantics from names;
- every map must compile with the same restricted CEL compiler and return an Object Patch;
- no compatibility read of the unpublished `reasoningMapping`, and no dual-read or importer.

The settings page edits the Reasoning Map in a fixed-height technical text box. Personal Map is the input value and Inherited Map is the placeholder;
clearing the input means deleting the Personal `map` leaf and restoring inheritance. The Renderer still only maintains the sparse Personal Model Rule and must not
expand Inherited values back into Personal overrides. Max Output Map is not open for editing for now and must be preserved as-is when saving other fields.

## Patch Order and Conflicts

Each request executes in a fixed order:

```text
reasoningLevel.map
        |
        v
maxOutputTokens.map
```

Two Maps may write different leaves under the same object, for example `reasoning.effort` and `reasoning.max_tokens`. If they write the same
path, or one writes a parent path while the other writes its child path, the request fails explicitly before the network; never rely on override order to silently decide the result.
In RFC 7396, `null` deletes a field, and arrays and other non-Object values replace the corresponding path as a whole.

## Typical Schema

```text
Anthropic Messages
├─ reasoningLevel -> thinking.type or output_config.effort
└─ maxOutputTokens -> max_tokens

OpenAI Chat Completions
├─ reasoningLevel -> reasoning_effort (or a compatible field confirmed by evidence)
└─ maxOutputTokens -> max_completion_tokens / max_tokens

OpenAI Responses
├─ reasoningLevel -> reasoning.effort
└─ maxOutputTokens -> max_output_tokens
```

Concrete expressions belong only to the Model Config Rule matching `providerId/modelId/api.type/baseURL`. Runtime and Adapter must not re-infer these fields from a
concrete model ID, Provider ID or API type.

## Built-in Fallback and Dedicated Rules (Todo 95)

Expression writing and formatting uniformly follow [Option Map Writing Style](option-map-writing-style.md): objects expanded, two-space indent, simple ternaries on one line. Writing style is maintained separately from the migration/compatibility constraints below.

- Cleanup of a dedicated Map only allows request equivalence for legal inputs: a same-named effort passes through directly, conditions sink to the changed field; an object branch is kept only when field presence differs. Never use `null` instead of omission, and do not change mode, budget or value range.
- API Schema fallback enhancement: Chat Completions outputs `thinking.type`, `enable_thinking`, `reasoning_effort` and `reasoning.effort` together, with off `disabled/none` unified as an off switch plus effort `none`; Responses uses only `reasoning.effort`; Messages uses `disabled` or Adaptive + original effort, without adding a manual budget mode.
- The mixed Chat fallback relies on assumptions the user has accepted: unknown fields are ignored, consistent duplicate controls may coexist, and in off mode extra effort may be ignored or allowed as `none`. Not a verified guarantee for every site; incompatibility errors normally, without deleting fields and retrying.
- The generic values still only has `disabled`; a tier is usable only after a legal tier is added; dedicated rules and Personal Map still override the fallback in the existing Overlay order. Reasoning Map does not write output caps.
- Renaming the non-native off tier is a separate compatibility change; without safety verification of Personal Map-only override and the execution entry, do not change `off/nothink` to `disabled`. Compatibility of legacy selections from limited sources cannot replace protecting the user Map semantics.
