# Todo 80: Streaming JSON Schema Output Support

> Status: draft, pending discussion
>
> Date: 2026-09-04

## Problem

Currently `responseJsonSchema` only takes effect on the non-streaming `generateText` path:

```text
generateText -> passes and encodes the JSON Schema
streamText   -> currently does not pass the JSON Schema
```

This is inconsistent with the goal that "when JSON Schema is supported, requests should be handled by the same contract", but production callers currently mainly use the non-streaming path, so it is unconfirmed whether this is a product capability to expand immediately or a deliberately kept boundary.

## Initial Thoughts

- Separately research whether streaming JSON Schema needs support, and whether it should return a "final object" or "object deltas".
- Prefer not adding a `ModelStreamEvent`: if the product only needs the final result, the complete object can be taken at stream end, reusing the existing result contract.
- If object deltas are truly needed, design the streaming events and Core/UI consumption chain separately; do not assume them early in this Todo.
- Research Anthropic Messages first, without extending other API Schemas.

## This Todo Does Not Handle Yet

- No changes to current production code;
- No change to non-streaming JSON Schema behavior;
- No full streaming event protocol design;
- No PDF, tool call or Provider Config layering.
