# Edit Tool Model-Visible Result Contract

## Background

The Edit tool's provider-visible `tool_result` is the basis on which the model judges whether an edit took effect and whether the file needs re-reading.
This document constrains the model-visible text on Edit success and failure, the escape matching of `old_string`, and the read state
judgment of read-before-edit.

## Behavior

- The model-visible text of a successful Edit needs a freshness suffix:
  ` (file state is current in your context — no need to Read it back)`。
- An Edit execution error entering the model context needs to be wrapped as
  `<tool_use_error>...</tool_use_error>`, but the raw error message used by UI/logs stays bare text.
- A `\uXXXX` escape in `old_string` should match the real character in the file, for example
  `<tag>` matches `<tag>`.
- A partial view read state that has been read and is unchanged can serve as the read-before-edit basis for Edit;
  after the file changes, the stale guard still must apply.

## Goals

1. The model-visible text of Edit success/error uses the fixed shapes above.
2. Keep the structured error type and UI display message of an Edit error uncontaminated by the `<tool_use_error>` wrapping.
3. Support `old_string` matching with a unicode escape fallback.
4. Keep stale file protection; do not relax write protection on changed files just because partial read state is allowed.

## Non-goals

- No changes to the desktop, Web or phone remote-control chains.
- No changes to the model-visible error format of other tools such as Read/Bash/WebSearch.

## Verification

- `apps/spark-cli/packages/core/tests/edit-tool-contract.test.ts`
- `pnpm typecheck`
- `pnpm lint`
