# Todo 74: Model Capability Layering and the PDF / Tool Calling / JSON Schema Output Contract

> Status: completed (streaming JSON Schema is still handled separately by Todo 80)
>
> Date: 2026-09-04
>
> Covers: GLM-5.3-Flash PDF, tool-calling capability display, strict JSON Schema output
>
> Note: Option `default` retirement, Reasoning Spec completion and explicitly passing request budgets were already completed by Todo 58, Todo 60 and follow-up implementations; this Todo does not re-discuss them.

## 1. Goal

Close off the responsibility boundary of model capability config, avoiding mixing the model's own facts, API protocol mapping and provider/endpoint special cases in the same layer. The end state: the current Effective Model Config is the sole runtime capability source; no ad hoc capability guessing by model name in the Adapter or UI.

```text
Model ID
  -> Model + API Schema
  -> Provider Site / Base URL
  -> Template + Model
  -> Provider Instance + Model
  -> Personal Provider Instance + Model
  -> Effective Model Config
  -> UI capability display and Runtime requests
```

## 2. Three Product Requirements

### 2.1 GLM-5.3-Flash Supports PDF Only Under Anthropic Messages

- The Model baseline does not mark GLM-5.3-Flash as globally supporting PDF.
- Only add a Model + API Rule for `glm-5.3-flash + anthropic-messages`, making that combination support PDF.
- OpenAI Chat and OpenAI Responses stay PDF-unsupported this round, with no later-layer override added.
- The concrete PDF encoding belongs to the API Schema / Adapter layer.
- This item adopts the product's internally confirmed capability requirement, no longer waiting for a generalized provider-capability discussion.
- Covers settings page display, Model Selection, attachment conversion and the actual request chain.

### 2.2 Tool Calling Is No Longer a Setting

- The settings page hides the "tool calling" edit item.
- Built-in Provider and Provider Template capability baselines are unified to `supportsToolCall: true`.
- The runtime keeps using this capability field; hiding the UI must not delete the capability or make Spark lose tool calling.

### 2.3 Structured Output Changes to Strict JSON Schema Semantics

- The existing field actually expresses "the caller provides a JSON Schema and requires the response to satisfy it".
- Evaluate renaming the field to `supportsJsonSchemaOutput`, clearing the "plain JSON / JSON mode / prompt JSON" ambiguity.
- The capability must be confirmed by Model, API Schema and Provider/Endpoint evidence, not inferred globally from the Model ID alone.
- Streaming JSON Schema is discussed separately in Todo 80; this Todo does not widen the streaming result contract early.

## 3. Model Config Layering Constraints

This Todo uses Todo 76's fixed order and Rule types, without defining another Provider/Endpoint hierarchy:

```text
Model
    -> Model + API Schema
    -> Provider Site / Base URL
    -> Template Model
    -> Provider Model
    -> Personal Provider Instance overlay
```

This Todo is only responsible for the field values, runtime passthrough and tests of PDF, tool calling and strict JSON Schema; each field lands per Todo 76's maintenance scope and Site override rules.

## 4. Current Implementation Facts and Items to Verify

- The current `ModelConfigRule` already supports `modelMatch`, `apiMatch`, `providerMatch` and `baseURLMatch`; the Builtin JSON already has multiple rule groups. Type splitting and group migration are Todo 76's job.
- The current Resolver uses ordered overlays; this Todo does not change their order, only consuming the unified Effective Model Config Todo 76 produces.
- A minimal capability matrix needs to be built: at which layer - Model, API Schema, Provider/Endpoint - GLM PDF, tool calling and strict JSON Schema are each declared.
- The current state and future support boundary of streaming JSON Schema are recorded in Todo 80, not re-implemented in this Todo.

## 5. Implementation Order

1. Update the Model Config design notes linked to this Todo, confirming the three layers' field responsibilities.
2. Update the GLM-5.3-Flash PDF capability and related tests.
3. Hide the tool-calling UI, keep the runtime capability and add regression tests.
4. Unify Structured Output to strict JSON Schema semantics and complete the field rename; streaming passthrough is handled separately per Todo 80.
5. Check Settings, Model Selection, Adapter, Runtime and tests for any remaining old fields or duplicate inference.
6. Complete UI and real-request verification on a MacBook Air; GUI E2E runs per the existing E2E flow, without disguising an environment block as a pass.

## 6. Acceptance Criteria

- GLM-5.3-Flash shows PDF input capability in the settings and selection chains, and actual attachment requests do not fail for missing config.
- The settings page no longer offers a tool-calling toggle, but tool-calling models still execute normally.
- The strict JSON Schema capability name, config and Runtime validation semantics are consistent; streaming behavior follows Todo 80's boundary.
- The three layers' responsibilities - Provider, API Schema, Endpoint rules - are unambiguously clear in code and docs.
- No new Option `default`, and the completed Reasoning and request-budget semantics are unchanged.

## 7. Relationship with Old Todos

2026-09-09 legacy workspace re-review: current Model Properties and Wiki test fixtures uniformly use `supportsJsonSchemaOutput`. The private `legacy*` DTO/reader for already-published old data still keeps the original `supportsStructuredOutput` field, with no mechanical renaming of the historical input format; old Provider imports still keep only the model contextWindow per the settled ruling, without bringing old capabilities into the new config. The formal Model Option protocol keeps rejecting both old and new flat capability fields - capabilities come only from properties. This clarifies the private old-format boundary, adds no compatibility for an unshipped intermediate state, and does not reopen this Todo.

- Todo 39's "strict JSON Schema output capability naming closure" is covered by this Todo; Todo 39 should be marked `superseded` and is no longer executed separately.
- Todo 58 and Todo 60 stay completed; this Todo does not re-implement Option default or Reasoning logic.

## Implementation Record (2026-09-04)

- Completed the repo-wide field switch `supportsStructuredOutput` → `supportsJsonSchemaOutput`; the Schema keeps strict object validation and the old field gets no migration compatibility.
- Removed the "tool calling" edit item from the settings page while keeping the runtime capability field; the Builtin baseline keeps providing Spark's required capability as `supportsToolCall: true`.
- Placed GLM-5.3-Flash's PDF capability in the `glm-5\\.3-flash + anthropic-messages` rule of `modelApiRules`; the Model baseline and other API Schemas still do not declare PDF.
- Added a Builtin integrity regression confirming the Anthropic combination supports PDF, the Chat combination does not, and the config file no longer contains the old field; affected Provider, Adapter and UI tests pass, `pnpm typecheck` and `pnpm lint` pass (0 errors).
- Todo 80's streaming JSON Schema passthrough is still untouched and keeps its draft boundary.
