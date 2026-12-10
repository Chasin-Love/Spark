# Read Tool Model-Visible Result Contract

## Background

The Read tool's provider-visible `tool_result` (including `is_error` and text content) is the model's only basis for understanding a read. This document constrains Read's model-visible shape for warnings, repeated reads, preflight failures, and image versus plain-text reads; structured output and internal error types are outside this consolidation.

## Goal

- Read's model-visible warning / dedup / preflight error copy and wrapping are fixed and regressible.
- Structured output and internal error types stay debuggable; only the model-visible text boundary is consolidated.

## Design

- The `file_unchanged` model-visible content is fixed as:
  `Wasted call — file unchanged since your last Read. Refer to that earlier tool_result instead.`
- A Read tool result inline warning uses a single-line `<system-reminder>body</system-reminder>`. This is the Read mapper's dedicated path and does not replace the global `wrapSystemReminderForSource(...)`.
- A successful non-empty text read does not append the old malware reminder; it only outputs the conditionally generated freshness / truncation reminder plus the line-numbered body.
- An image Read's provider-visible tool result keeps only the image block. Size and coordinate conversion data from image resize stays in the structured output, but no extra text block is generated.
- When Read input semantic preflight fails, the handler catches the custom issue from `ReadInputSchema.parse(...)` and throws a recoverable `ToolExecutionFailed` with message `<tool_use_error>${issue.message}</tool_use_error>`.
- Non-Read or non-custom semantic validation errors keep the existing generic validation path, so not every schema error gets mis-wrapped as `<tool_use_error>`.

## Acceptance

- `read-tool-contract.test.ts` covers: successful text does not append the old safety reminder, images carry only a media block, dedup copy, the Read warning single-line wrapper, and `<tool_use_error>` for binary/device preflight.
