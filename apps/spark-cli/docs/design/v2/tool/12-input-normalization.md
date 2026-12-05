# Tool Input Normalization Design v2

Implementation status (2026-05-08): landed. The adapter layer handles, through
`packages/adapters/src/model/tool-input-normalization.ts`, the stringified tool input returned by `generateText()` and
`streamText()`; the executor layer, through
`packages/core/src/tool/input-normalization.ts`, runs on the initial input and the input updated by the `PreToolUse` hook,
and the input modified by the permission broker, the top-level JSON safe parse and `runtimeInputSchema.safeParse()` uniformly.
Regression coverage is in `packages/adapters/tests/tool-input-normalization.test.ts` and
`packages/core/tests/tool-input-normalization.test.ts`, including malformed JSON degradation, runtime schema defaults,
hook updated input and broker modified input.

## Background

Some provider / model adapters return the tool input as a JSON string instead of returning an object directly. For example:

```json
{
  "name": "Bash",
  "input": "{\"command\":\"python3 -c \\\"print(1)\\\"\"}"
}
```

If the runtime hands this string directly to the tool handler, the `inputSchema` / runtime schema easily fails before execution, and in severe cases it spreads the exception path to a boundary that should not crash. Spark v2 needs to converge this kind of abnormal input into a "recoverable input error", rather than letting the process throw an unexpected exception because of JSON parsing or tool parsing.

## Goals

1. Be compatible with the provider anomaly where "the top-level tool input is wrapped into a JSON string".
2. The compatibility logic must be split into two layers, to avoid pushing every dirty-input assumption onto a single tool handler.
3. Both layers must use safe parse; a parse failure may only degrade, record diagnostics and continue on the recoverable error path, and must not crash the process directly.
4. Tool-aware normalization must be done through an explicit contract, and a module outside the handler must not depend on the internal implementation details of a tool.

## Two-layer strategy

### Layer 1: Model Adapter generic normalization

Location: `packages/adapters/src/model/*`

Responsibilities:

- When the `toolCall.input` / `toolCall.args` returned by the provider is a string, try to parse it as JSON. An empty string or a string with only whitespace
  is treated directly as `{}` (no arguments given), and does not count as a parse failure.
- If parsing succeeds, the parsed value is passed downstream as the tool call input.
- If parsing fails, return a `{}` carrying a parse-failure marker: the marker is a symbol key, whose value is a preview of the first 200 code units of the original string and the original length
  (root `docs/model-tool-call-validation.md` "Malformed tool input JSON"), and record minimal diagnostic information, such as the tool name,
  the source stage and the string length.
- The diagnostics must not contain the complete original input, to avoid logs leaking user content.

Failure semantics:

- It must not throw an exception.
- At the adapter layer, a failed input must not be faked into a valid business object: `{}` carries the marker, and the executor returns a JSON-cannot-be-parsed error accordingly, without running the tool.
- The original string is not passed down as the input: the tool_use input enters the provider history and the persisted tool part, a string is not a valid tool_use input under some provider
  protocols, and on cold restore it would also be written as `{ value: <string> }`, inconsistent with the live request. The symbol key does not enter JSON,
  so the history, persistence and model-io are all `{}`.

Coverage:

- The `toolCalls` of `generateText()`
- The `tool_call` events in `streamText()`

### Layer 2: Tool-aware normalization in the Tool Runtime

Location: `packages/core/src/tool/*`

Responsibilities:

- Before `validateInput`, permission, hook and handler, the executor does one more tool-aware normalization of the tool input.
- This layer first tries again to handle the leftover "top-level string JSON", covering non-adapter sources such as old transcripts, hook-modified input and permission-broker-modified input.
- Then it uses `runtimeInputSchema.safeParse()` for safe normalization:
  - If it succeeds, execution continues with the parsed, standardized result.
  - If it fails, the previous step's input is kept, and the existing `inputSchema` validation and recoverable error return continue.

Here "tool-aware" means:

- Each tool's runtime schema decides the defaults, field trimming, strictness and extra constraints.
- The executor does not hard-code the internal rules of Bash / Read / Edit, and only consumes the explicit `runtimeInputSchema` contract.
- If a tool needs legacy field mapping or more complex compatibility in the future, it should be extended in the same layer, rather than scattered inside the handler.
- The runtime schema of `Read` uses preprocess to correct `offset` / `limit` / `length` (including renaming `length` to `limit`), and then validates the fields
  (rules see [01-read.md "Input correction"](./01-read.md#输入修正)). The preprocess belongs only to the runtime schema; the provider-visible
  JSON Schema is still generated from the unwrapped field schema, and the tools segment bytes do not change.

Failure semantics:

- A `safeParse` failure must not throw.
- A failure must degrade to the normal schema validation / permission error path.
- Model original input (initial): when the JSON Schema passes but the runtime schema fails with readable issues, the executor, before `validateInput`,
  returns `InputValidationError` (rules see root `docs/model-tool-call-validation.md`). Semantic checks that need friendly text are written in
  `validateInput`, not in the runtime schema.
- After a hook or permission broker returns `modifiedInput`, the second-layer normalization must be run again.

## Execution order

The tool runtime scheduling order is updated to:

1. The adapter layer normalizes the original tool input returned by the provider
2. The executor layer does tool-aware normalization
3. JSON Schema validation; when the JSON Schema or the runtime schema fails, `InputValidationError` is returned
4. `validateInput`
5. `PreToolUse` hook
6. If a hook updated the input, run the second-layer normalization again
7. permission check / broker
8. If the broker modified the input, run the second-layer normalization again
9. The handler runs

## Non-goals

- This implementation does not support automatic expansion of arbitrarily deep recursively nested string JSON.
- Do not bypass a tool's explicit schema in order to be compatible with wrong input.
- Do not silently replace malformed JSON with a business default object and continue running a tool that has side effects.

## Test requirements

At least the following scenarios must be covered:

1. The adapter layer successfully restores a stringified object to an object.
2. When the adapter layer meets an illegal JSON string it does not throw, and returns a `{}` carrying the parse-failure marker; the executor does not run the tool, and returns a JSON-cannot-be-parsed error.
3. The stream `tool_call` event also uses the same normalization strategy.
4. When the adapter did not handle it, the executor layer can still restore a stringified object to an object.
5. The executor layer consumes the defaults or normalized result of `runtimeInputSchema.safeParse()`.
6. When the executor meets an illegal JSON string it does not throw, and instead returns the existing recoverable input error.
7. When the `PreToolUse` hook returns `updatedInput`, the executor must run the second-layer normalization again.
8. When the permission broker returns `modifiedInput`, the executor must run the second-layer normalization again.
9. The `offset` / `limit` / `length` correction of `Read` takes effect before JSON Schema validation, and the corrected input enters the handler.
