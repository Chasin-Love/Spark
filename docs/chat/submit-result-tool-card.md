# submit_result Tool Card ("Result Submitted")

## Release Status

Design finalized, implemented in commits after this spec. Pre-existing facts:

- The actor side pane is **not** an independent transcript renderer — `WorkflowActorSessionSidePane` mounts a nested read-only
  `SessionPane` (`packages/ui/src/app-shell/WorkflowActorSessionSidePane.tsx:86-101`, whose file comment
  explicitly says live streaming / cold resume / replay all go through the existing SessionPane chain), so `submit_result` arrives as an ordinary v4
  `toolCall` row, rendered by the main session's same ToolCallBlocks registry;
- `submit_result` is not in the UI known-tools table (`packages/shared/src/tool-identity.ts`'s
  `SPARK_KNOWN_TOOL_NAMES` ends at `CreateWorkflow`) → family `"unknown"` →
  `FallbackToolCallBlock`: wrench icon, a capitalized label "Submit_result", and **the entire toolCall
  object**'s `JSON.stringify(…, null, 2)` bare `<pre>` (`renderers/fallback.tsx:63-67`, still using
  the off-token `text-ui-xs`);
- The payload is all on the **input** side: the tool output schema has only `{status: "accepted"}`
  (`apps/spark-cli/packages/contracts/src/tools/submit-result.ts:29-33`); the input is the single key
  `{result: <unknown>}` — each ask's concrete JSON Schema travels via the instruction trailer rather than the tool declaration (declarations frozen to keep
  prompt cache）。

(2026-09-01 user ruling) The rejected-state card becomes a non-expandable flat row — the per-field violation panel is wholly removed (along with
`parseSubmitResultViolations` and the `violationsHeading` entries); the rejection original text stays reachable via the failed-state `statusTooltip`
(copyable on hover); accept/stop state expand behavior unchanged.

## Feature Summary

| Field | Value |
| --- | --- |
| Change | ToolCallBlocks registry registers a `submit_result`-dedicated renderer: label 「已提交结果」 (Result Submitted) (phase-graded), body smart-renders `input.result` (string → prose; object/array → syntax-highlighted JSON CodeBlock), collapsed by default, expandable; the rejected state is a non-expandable flat row (rejection original text via failed-state tooltip, see the Release Status 2026-09-01 ruling) |
| User-visible surfaces | Tool card (actor side pane and main session share the same registry — fix once, both sides improve). No new display kind, no protocol change, no CLI change |
| Existing behavior | fallback rendering: "Submit_result" + a bare JSON dump of the entire toolCall |
| State owner | No new state. Pure read-time projection: read `toolCall.input.result` directly (same precedent as `RespondToCoordinator` reading `input.summary` directly) |
| Out of scope | display union new members; CLI/engine changes; per-ask schema-aware field-level rendering; generic zh/en key-parity tests |

## Clarification Log

| Round | Question | User answer | Boundary fixed |
| --- | --- | --- | --- |
| 1 | How the body renders the submitted object | **Smart routing**: string → prose, object → JSON CodeBlock | Route by type after normalization; both paths have existing idioms (run error copy's prose argument / `mcp.tsx`'s CodeBlock block) |
| 1 | Expanded or collapsed by default | **Collapsed by default**, expandable | Same rule as the other tool cards; the collapsed header gives a one-line result summary |
| 1 | What rejection (schema-violation retry) shows | **Rejection label + violation line** | The handler's violation copy format is stable (`<path>: expected …, got …`), the retry loop is readable in the transcript |

## Boundary Decisions

| Boundary | Decision | Includes | Excludes / prunes | Source |
| --- | --- | --- | --- | --- |
| Route registration | `packages/shared/src/tool-identity.ts`: add the **literal** `"submit_result"` to `SPARK_KNOWN_TOOL_NAMES`, `TOOL_FAMILY_BY_NAME` assigns family `"workflow"` (the Record is total, TS enforces pairing); inside the `workflow` case of `resolveRenderer.ts`, dispatch the new renderer by `identity.toolName` | Case-insensitive matching already exists (`normalizeZCodeToolName` goes through a lowercase table), but the underscore must be literally present — the wire name is `submit_result`, the repo's only snake_case tool | Do not create a new family (same precedent as the `message` family for `RespondToCoordinator`: dispatch by name within the family); no CLI-side rename | `RespondToCoordinator` precedent (`resolveRenderer.ts:74-76`) |
| Data source | The renderer reads `toolCall.input.result` directly; the accepted-state output is always "The result was accepted.", no information, not read | `input` is already a parsed object via `toolCallRowAdapter.ts:38-55`; the streaming first frame may be `{}` or half-baked (`inputPreviewComplete: false`) | **Do not add** a display union member — that needs contract + v4 + UI parser + producer in four-way lockstep (`toolDisplay.ts:125-128` records a skew pit where a missing spot silently degraded), and the payload is all on the input side anyway | scout both sides' agreed conclusion |
| result normalization | A string first tries one lenient `JSON.parse`; if it parses to an object/array, use the parsed value; parse failure or already a string → treated as prose | This is the **read-side mirror** of the engine-side live conclusion: `engine/scheduler.ts:252-278` records "real models often serialize `result` into a JSON string" and does the same single lenient parse; UI-side `toRecord` (`respond-to-coordinator.tsx:13-29`) is the same idiom | Normalize only at read time, never rewrite any data; no multi-layer recursive parse (the engine also parses only once) | `scheduler.ts:252-278` + `toRecord` precedent |
| body rendering (prose branch) | After normalization, a string → body-text rendering (pre-wrap, semantic tokens, **non-mono**) | Human language is prose — `WorkflowRunSidePane.tsx:329-336` cites the same DESIGN.md argument for run error copy (mono reserved for paths/commands/code/identifiers/terminal data) | No markdown rendering (the result string has no markdown contract; rendering rich text would be a groundless guess) | DESIGN.md + run error copy precedent |
| body rendering (JSON branch) | Object/array/other non-string → `JSON.stringify(…, null, 2)` into `CodeBlock language="json"`, the `mcp.tsx:283-294` container idiom (`max-h` scrolling + `rounded-xl border border-border bg-card`) | CodeBlock respects the user code font-size setting (DESIGN.md:189/220); incidentally fixes fallback's off-token `text-ui-xs` (DESIGN.md:203 reserves xs for badges/counters) | No hand-rolled `<pre>` (that would bypass the code font-size setting) | `mcp.tsx` idiom + DESIGN.md |
| Collapse and streaming gate | Collapsed by default (`canToggle`); **`hasDetails` gate**: expand/`renderContent` offered only when the `result` key is present in `input` (`send-message.tsx:112,192-193,206` verbatim idiom); the collapsed header has a one-line truncated summary (single-line compression of the normalized result) | `ToolSnapshotFieldNotice` kept (the fixed pairing of every non-fallback renderer with ToolLayout, `send-message.tsx:208-215`) | Do not give an empty first frame an expand entry to an empty panel; do not use `summaryAction` (it short-circuits the whole body, `ToolLayout.tsx:101/109/286`) | `send-message.tsx` precedent |
| Label phases | New i18n block `chat.toolCall.submitResult.*`, both locales next to the `respondToCoordinator` block: completed → `submitted` 「已提交结果」 / "Result submitted"; pending/in_progress → `submitting` 「正在提交结果」 / "Submitting result"; failed → `rejected` 「提交被驳回」 / "Submission rejected"; stopped → `stopped` 「提交已停止」 / "Submission stopped" | A missing key silently renders the bare key (`IntlProvider.tsx:109` `messages[id] ?? id`) → both locales **must** land in the same commit | Do not reuse respondToCoordinator's keys (different semantics: that side is "reply", this side is "submit result") | i18n mechanism fact |
| Rejected-state body | (2026-09-01 user ruling) On `failed` the card is a non-expandable flat row: no toggle entry, no expanded body. The rejection original text stays reachable via the failed-state `statusTooltip` (copyable on hover) | Phase label 「提交被驳回」 (Submission rejected) + failed-state status label and tooltip | The per-field violation panel is wholly removed (`parseSubmitResultViolations` and `violationsHeading` entries deleted together); the schema is not restated in the UI | user ruling + failed-state tooltip idiom |
| Test ownership | New `packages/ui/test/` `submitResultToolCallBlock.test.tsx` (rendering each state) + `packages/shared` tool-identity assertion extension | No existing e2e fixture contains a submit_result row (scout exhaustive scan confirmed) — unit tests fabricating a toolCall suffice, e2e not in this round | — | scout-verified negative fact |

## Data Flow

```
actor session (real persistent session)
  → v4 toolCall row {toolName: "submit_result", input: {result: <JSON | JSON-string>}, output: {text: "The result was accepted." | violation text}}
  → toolCallRowAdapter (input passed through as-is; streaming frames rebuilt via preview, inputPreviewComplete=false)
  → resolveToolCallIdentity: SPARK_KNOWN_TOOL_NAMES hits "submit_result" → family "workflow"
  → resolveRenderer: the workflow case dispatches by toolName → SubmitResultToolCallBlock
      Label: phase → chat.toolCall.submitResult.{submitting|submitted|rejected|stopped}
      body (behind the hasDetails gate, collapsed by default):
        normalize(input.result): string that parses to object/array → parsed value
        ├─ string → prose body (pre-wrap, non-mono)
        └─ object/array/other → CodeBlock language="json" (mcp.tsx container idiom)
      failed branch: card is a non-expandable flat row; rejection original text reachable via failed-state statusTooltip (no expanded body)
```

## Invariants

- Pure UI projection: writes no state, changes no CLI/protocol/display union; fix one place (the registry) and both sides (main session +
  actor side pane) take effect.
- Normalization happens only at read time: `JSON.parse` at most once (the engine's same leniency), failure treated as a string, never throwing to
  break the card.
- An empty/half-baked streaming frame never offers an expand entry to an empty panel (the `hasDetails` gate).
- Both locales' `chat.toolCall.submitResult.*` land in the same commit — a missing key rendering the bare key is a silent degradation.
- mono only for data (JSON branch); human language (prose branch, the label before violation lines) uses body tokens.

## Tests

| Case | Location |
| --- | --- |
| Routing: `submit_result` hits family `workflow`; resolveRenderer dispatches to the new renderer; `CreateWorkflow` still dispatches to the original renderer (intra-family dispatch does no collateral damage) | `packages/shared` tool-identity assertions + `packages/ui/test/` (following resolveRenderer's existing test pattern) |
| completed + object result → label 「已提交结果」 (Result Submitted) + expanded JSON CodeBlock | `packages/ui/test/submitResultToolCallBlock.test.tsx` (new) |
| completed + plain string result → prose body (no CodeBlock) | same as above |
| completed + JSON string result (`"{\"a\":1}"`) → unwrapped to object, CodeBlock branch | same as above |
| streaming empty frame (`input` without the `result` key) → no expand entry, no empty panel | same as above |
| failed → label 「提交被驳回」 (Submission Rejected) + non-expandable flat row (no toggle, no body); rejection original text via failed-state statusTooltip | same as above |
| stopped → 「提交已停止」 (Submission Stopped) | same as above |
| both locale keys present (`submitting`/`submitted`/`rejected`/`stopped` × zh/en) | same as above (or i18n assertion test) |

## Follow-ups (Recorded, Out of This Feature's Scope)

| Item | Why not now |
| --- | --- |
| per-ask schema-aware field-level rendering (key-value card) | the ask's JSON Schema lives only in the instruction trailer, unreachable by the UI; delivering it to the UI would touch the protocol |
| generic zh/en key-parity test | the repo lacking this test is a pre-existing fact (scout confirmed); filling it is an independent round of infrastructure |
| e2e fixture with a submit_result row | this round's unit tests fabricating toolCall suffice; the e2e scenario is designed together with the workflow e2e skeleton |
