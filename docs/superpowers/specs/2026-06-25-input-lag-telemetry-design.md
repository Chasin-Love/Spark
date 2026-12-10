# Input-box lag telemetry design (perf_ui_input_lag)

Date: 2026-06-25
Status: designed, not implemented

## Background and goal

The chat input box is a Lexical rich-text editor (`packages/ui/src/LexicalChatInput.tsx`),
not a plain textarea. Users report a typing-lag feel with long text / continuous input.

The existing `uiPerfArmsTelemetry.ts` already covers **output-side** performance (first token, message completion,
agent step, stream stall `perf_ui_stream_stall`), but has no **input-side** lag observation.
This design adds a new telemetry event, reporting input-handling latency to ARMS, to verify the root cause with live data and quantify the feel.

Non-goal: no end-to-end "keypress to paint" latency (no keydown<->rAF pairing);
no session-level aggregated distribution (v1 only catches over-threshold lag spikes).

## Where the lag happens (root-cause hypothesis)

Each keystroke triggers:

```
editor content change
  → Lexical update
  → TextContentPlugin's registerUpdateListener callback
      → getEditorMarkdown(editorState)   // $getRoot().getTextContent() full serialization, O(n)
      → getEditorMarkdown(prevEditorState) // full serialization again
      → nextText !== previousText comparison
      → onChange(nextText)                // synchronously triggers parent setState → React re-render
```

The hotspots are the two full serializations plus the synchronous re-render triggered by `onChange`. The longer the text,
the slower `getTextContent()` - this is the primary root-cause hypothesis, verified via the `text_length` dimension.

## Design

### 1. Event and measurement scope

- New event `perf_ui_input_lag`, reusing the existing group `UI_PERF_ARMS_GROUP = "ui_perf"`.
- Add to the existing `packages/ui/src/lib/uiPerfArmsTelemetry.ts`, **no new file**,
  same source and group as `perf_ui_stream_stall`.
- Measurement point: the `TextContentPlugin` update listener in `LexicalChatInput.tsx`.
  Wrap the synchronous handling of `getEditorMarkdown + onChange` with `performance.now()`,
  giving the **single input-handling cost lagMs**.
- Scope: only the synchronous cost inside the listener, **not traced to browser paint**.
  Consistent with the plain "real interval" scope of `perf_ui_stream_stall`, no rAF-pairing complexity introduced.

### 2. Trigger conditions, thresholds and exception handling

- **Report only over the threshold**.
- `INPUT_LAG_REPORT_THRESHOLD_MS = 500`: a conservative start, catching only the worst lag,
  with tiny event volume; exported as a constant, can be tightened later based on the live distribution
  (same style as `STREAM_STALL_REPORT_THRESHOLD_MS`).
- `INPUT_LAG_SANITY_MAX_MS = 5000`: above this it is most likely breakpoint debugging, a suspended tab,
  or device sleep-wake; drop it to avoid polluting the distribution (same idea as `LAUNCH_TO_INPUT_SANITY_MAX_MS`).
- **Failure does not block**: reuse the existing `emit()`; a report failure only `logger.warn`, never affecting the input main flow.

**Exclusions (not counted as typing lag):**

1. **During IME composition**: during zh/Japanese IME composition, updates are frequent and naturally costly, which would be a false positive, so exclude.
   - Implementation detail: the update listener itself does not directly carry isComposing; it must be read from the editor root's
     composition state (or the root element `isComposing`) - whether Lexical exposes this, **confirm when writing the plan**.
2. **Programmatic rewrites**: `replaceEditorText` / `setText` / mention insertion / history-navigation backfill -
   such non-user-keystroke `editor.update` changes many nodes at once with high cost, but is not typing lag, so exclude.
   - Implementation: tag these `editor.update` calls with a Lexical update **tag**;
     the listener reads `tags: Set<string>` and skips on a hit. **Tag naming and mount point decided when writing the plan**.

### 3. Event fields (payload)

Reuse the existing `ArmsCustomEventPayload` (`name` / `group` / `value` / `properties`):

| Field | Value | Purpose |
|------|-----|------|
| `name` | `"perf_ui_input_lag"` | event name |
| `group` | `"ui_perf"` | reuse the existing group |
| `value` | `Math.round(lagMs)` | main metric, dashboard distribution/p95 |
| `properties.lag_ms` | same as value | mirrors stream_stall's `stall_ms`, for dimension filtering |
| `properties.text_length` | current editor text length | key attribution: verifies "the longer the text, the more lag" |
| `properties.task_id` | current taskId (empty in draft state) | correlates the session, same scope as other ui_perf events |

Not included (YAGNI): text content (privacy + size), model (input side is model-independent),
mention count (v1 looks at text_length first; add when needed).

### 4. Wiring and tests

**Wiring (symmetric to stream_stall):**

- `uiPerfArmsTelemetry.ts` adds the export `recordInputLag(params: { lagMs; textLength; taskId? })`,
  going through the existing `emit()` internally. No new reporter; reuse the existing `armsReporter`
  (`Root.tsx` already `setUiPerfArmsReporter`, **no Root change needed**).
- The `TextContentPlugin` in `LexicalChatInput.tsx`: `performance.now()` wraps
  `getEditorMarkdown + onChange`, computes `lagMs`; reads `tags` to skip programmatic rewrites,
  skips the IME composition state; calls `recordInputLag` when `lagMs > 500 && lagMs <= 5000`,
  with `text_length` from `nextText.length`.

**Tests (mostly pure functions, same style as `chatErrorArmsTelemetry.test.ts`):**

1. Extract the decision into a pure function `shouldReportInputLag({ lagMs, isProgrammatic, isComposing })`,
   unit tests cover: below threshold no report, over threshold report, over sanity max no report, programmatic skip, IME skip.
2. `recordInputLag`: silent without a reporter, correct payload fields with a reporter,
   only warn without throwing when the reporter throws.
3. No heavy component-level E2E: Lexical update behavior is unstable under jsdom, and the decision logic is already covered by the pure function.

**Changed files:**

- `packages/ui/src/lib/uiPerfArmsTelemetry.ts`: add constants + `recordInputLag` + `shouldReportInputLag`.
- `packages/ui/src/LexicalChatInput.tsx`: `TextContentPlugin` wiring + tagging programmatic updates.
- `packages/ui/test/uiPerfArmsTelemetry*.test.ts`: append/add test cases.

## Key decision record

- Coverage: not limited to a single symptom; the telemetry covers what can be measured, v1 focuses on keystroke-handling latency.
- Reporting policy: report only over-threshold lag (minimal event volume; comments in several code places worry about flooding from per-keystroke reporting).
- Measurement mechanism: `performance.now` timing inside the update listener (closest to the real processing cost, smallest change).
- Threshold: 500ms (user-specified, conservative start).
- Programmatic rewrites: excluded (only pure typing feel, cleanest scope).
