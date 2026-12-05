# Model Trajectory E2E Coverage Matrix

This document defines the end-to-end acceptance semantics of the Model Trajectory Viewer. The coverage threshold is aggregated over a fixed range
`1f015ca1726a4e1f932c6e87b8b7ce64623317af..f5ce7b4b360eaec0a396b55f1e2ad36586ecd837`、
of executable TypeScript/TSX changed lines attributable to trajectory capability, with a target of no less than 95%. The attribution set is fixed as
`3e00cec9d0`、`bfcef0c9c4`、`1d434a6dda`、`65156894ac`、`274ebbd8f4`、`f5ce7b4b36`，
corresponding to native scrolling, reasoning persistence, tool metadata projection, trajectory UX, content search and bounded tail reading;
Unrelated changes that entered staging in the same period, such as provider, media, settings and generic task action tracing, must not be counted in
the denominator. Pure docs, test code, translation dictionaries and pure CSS do not enter the executable-line denominator, but their visuals and copy must be covered by E2E
assertions. The Renderer uses Istanbul coverage; the Desktop host / CLI use V8 coverage. The default expansion of `094ac1c5a1`
is the current behavior after the upper bound; E2E keeps the regression assertion, but it does not enter this fixed denominator.

## State Dimensions and Pruning

| Dimension | Accepted states                                                        | Pruned                                                                                                                |
| -------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Data     | records, `error-text`, record error; complete records and legacy-format compatible records | Pane loading/empty/read-error are existing generic states and do not enter the changed-line E2E of this UX refactor; JSONL projection semantics are model-vendor independent |
| Content type | System, User, Reasoning, Assistant, Tool Call, Tool Result, record error | No Cartesian product of the six content types; covered in one composite fixture                                                                    |
| Expansion | default expanded, single-row collapsed, all, custom types, overflow body | Do not repeat the same toggle assertion per row                                                                                           |
| Search   | no results, single result, multiple results, prev/next navigation, collapsed hit, hit outside the virtual window | Case and whitespace normalization are covered by unit tests; E2E verifies the product path                                                                       |
| List     | short list, long-list virtualization, dynamic measurement after expansion | Not rerun per fixed record count; the long list represents the scale boundary                                                                           |
| Viewport | Desktop standard width, narrow sidebar                                 | `/remote` creates no new Agent runtime; shared-host compatibility is covered by the component and existing remote regression                                           |

## Accepted Cases

| ID    | Setup                                                                                            | Action                                                     | Assertions                                                                                                                                                                                                   | Automation merge           |
| ----- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| TRJ01 | A real main-turn creates the task/session; first read the model-io actually written by the CLI, then append deterministic records containing all six content types | After explicitly fixing `zh-CN`, open the trajectory from the real task right-click menu | The CLI actually records the main-turn response/reasoning; the Host reads the current task file; source, finish reason and the six content types are projected correctly through stable semantic attributes; representative Chinese copy, tokens, durations and tool name/id are all correct, and functional assertions do not depend on English display text | live writer/host-read spec |
| TRJ02 | Inject compatible JSONL: full → delta, top-level tool metadata, `error-text`, record error       | Open the trajectory and expand the error row               | The new user after delta reconstruction is visible and the old assistant is not duplicated as Input; tool name/id are separated; the error summary takes value; expansion uses destructive styling; record error is visible | fixture projection spec    |
| TRJ03 | Composite content with normal and extra-tall bodies                                              | Verify default expansion; click a whole row to collapse/re-expand, copy, expand/collapse the overflow full text | Default expanded; a whole row can collapse and restore; copy only works in the expanded state; the extra-tall body mask and centered expansion pill work; line breaks are preserved | interaction spec           |
| TRJ04 | All six content types present at once                                                            | Expand/collapse all; toggle Reasoning and Tool Result separately in the menu | Batch state takes effect immediately; the two custom toggles affect only their target types; a later command overrides the old single-row override | interaction spec           |
| TRJ05 | Generate multi-call data beyond the virtualization threshold, with several rows of different heights | Scroll to the middle, expand a row with a stable key, scroll out of the mounted window and return | Only records near the window are rendered; dynamic measurement does not overlap; the header sticks to the top; expansion state survives a real unmount/remount | virtual/search spec        |
| TRJ06 | Multiple hits distributed across rendered records                                                | Search, previous/next, close search                        | Total count and index are correct; active and normal hits have distinct styles; navigation does not flicker; after closing, highlights clear and user expansion state restores | virtual/search spec        |
| TRJ07 | The only hit is inside a collapsed body and outside the virtual window                           | Search and navigate to the hit                             | The target record scrolls into view, its row auto-expands, and the hit is highlighted and centered | virtual/search spec        |
| TRJ08 | Narrow sidebar with full tool name/id                                                            | Narrow the Desktop renderer                                | No horizontal page scrolling; tool name is complete; the visible right edge of the action column is within 2px of error | narrow-layout spec         |
| TRJ09 | Create a sparse model-io over 32 MiB and append a complete recent record at the tail           | Refresh the trajectory                                     | The Host reads only the bounded tail, drops the partial line at the start, keeps the recent record, and shows a truncated hint | bounded-tail spec          |

## Coverage Responsibility

| Layer                 | E2E responsibility                                     | Supplementary tests                     |
| --------------------- | ------------------------------------------------------ | --------------------------------------- |
| CLI writer            | TRJ01 verifies reasoningText is actually persisted     | runner unit verifies extraction and bounded append |
| Service projection    | TRJ01/TRJ02 verify file read, delta, and tool/error metadata flow through | modelTrajectory unit covers malformed rows and limit |
| UI rendering          | TRJ01-TRJ04/TRJ08                                      | pure formatter and expansion state unit tests |
| Virtualization/search | TRJ05-TRJ07                                            | search/highlight pure-logic unit tests  |

## 95% Audit Rules

1. Set `SPARK_E2E_COVERAGE=1` when running trajectory E2E.
2. After merging the Renderer Istanbul and Node V8 reports, filter only relevant executable changed lines inside the fixed range and introduced by the trajectory commits above; attribute by blame at the target revision, with Babel/Istanbul statement start lines determining TS/TSX executable lines.
3. Every case must have setup, action and assertion; merely passing through code does not count as semantic coverage.
4. If the aggregate is below 95%, first add product-meaningful cases/assertions; do not fake coverage with assertion-free calls.
5. Finally run `typecheck:e2e`, root `typecheck`, `lint` and the fixture check together.

## 2026-08-24 Historical Execution Evidence

- Formal case: `conversation-session-model-trajectory-viewer.test.ts`; TRJ01–TRJ08 are all merged into one real Desktop/host chain run, and have passed human review and the formal admission audit.
- The case-local provider fixture and manifest have passed `e2e:fixture:check`; the runtime model-io file is created by the spec with the real task id.
- The formal `SPARK_E2E_COVERAGE=1` run passed; artifact run id:
  `desktop-e2e-20260824030501067-p90124-d7b5300b50c7a917`。
- After merging the Renderer/host source reports with the corresponding CLI V8 dist lines, conservatively counting all 27 lines added to the CLI this time,
  the changed-line hit is **1382 / 1437 (96.17%)**, above the 95% threshold.
- The new CLI `runner-debug` generate, stream and reasoning normalization paths all have hits in the same V8 report;
  the reasoning array contents and null-value boundaries remain precisely asserted by runner unit.

This evidence predates the bounded-tail-read fix in `f5ce7b4b36`; it only proves the UX-refactor coverage at that time and cannot serve as the final proof for the current
95% threshold. The current audit must regenerate single-run evidence over TRJ01–TRJ09 and the fixed denominator.

## 2026-08-27 Current Execution Evidence

- Formal case: `conversation-session-model-trajectory-viewer.test.ts`; TRJ01–TRJ09 passed in a single formal replay
  with the fully rebuilt run id: `desktop-e2e-20260827-131338-656`, exit code `0`, first-time pass
  rate `100%`。
- The case-local DeepSeek fixture is explicitly combined with the common fixture; the case first has the real CLI main-turn write model-io containing
  `response.reasoningText`, then appends deterministic records, and enters the Pane through the real task right-click menu.
- The same run collects Renderer Istanbul, Host V8 and CLI V8. The intersection audit of fixed-revision blame and executable lines
  gives the following results:

| Coverage source   | Hits / changed executable lines |  Coverage |
| ----------------- | ------------------------------: | ---------: |
| Renderer Istanbul |                       397 / 413 |     96.13% |
| Host V8           |                         37 / 38 |     97.37% |
| CLI V8            |                           6 / 6 |       100% |
| Total             |                   **440 / 457** | **96.28%** |

- The CLI report lands on the compiled `runner-debug.js`; the generate/stream
  `reasoningText` and `modelIOReasoningText` for the corresponding source executable lines both hit in the same V8 report. The 17 unhit lines are mainly unreachable
  unreferenced legacy components, a copy-failure catch, a no-content fallback, an unserializable-payload catch and scroll corrections for a search range already outside the viewport;
  they do not affect the 95% threshold, and no assertion-free calls were used to manufacture hits.
