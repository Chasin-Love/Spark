# Input box lag telemetry (perf_ui_input_lag) implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `perf_ui_input_lag` telemetry event on the Lexical chat input box, reporting stalls where a single input handling pass exceeds the threshold to ARMS.

**Architecture:** Inside `TextContentPlugin`'s update listener, measure the synchronous duration of "getEditorMarkdown + onChange" with `performance.now()`; exclude IME composition state (`editor.isComposing()`) and programmatic rewrites (a custom update tag); when over 500ms and <=5000ms, call the telemetry layer's `recordInputLag`. The telemetry layer lives in the same file and group as the existing `perf_ui_stream_stall`; the decision logic is extracted into a pure function with unit tests.

**Tech Stack:** TypeScript, React, Lexical, vitest, Alibaba Cloud RUM (ARMS) custom events.

## Global Constraints

- Current branch `feat/input-lag-telemetry`; **never commit directly to staging/main**.
- Telemetry is part of the observability path: **reporting failure only warns, it never blocks the input main flow** (reuse the existing `emit()`).
- Reuse the existing group `UI_PERF_ARMS_GROUP = "ui_perf"`; do not create a new reporter, do not change `Root.tsx`.
- Threshold `INPUT_LAG_REPORT_THRESHOLD_MS = 500`; sanity cap `INPUT_LAG_SANITY_MAX_MS = 5000`.
- Unit test command: `pnpm --filter @spark/ui exec vitest run test/uiPerfArmsTelemetry.test.ts`.
- Type check: `pnpm typecheck` (repo root, includes packages/ui).
- No heavy component-level E2E: Lexical update behavior is unstable under jsdom; the decision logic is covered by pure-function tests.

---

### Task 1: telemetry layer - constants, pure-function decision, reporting function

**Files:**
- Modify: `packages/ui/src/lib/uiPerfArmsTelemetry.ts` (append at end of file, after the stream stall section)
- Test: `packages/ui/test/uiPerfArmsTelemetry.test.ts` (add a new `describe("input lag", ...)`)

**Interfaces:**
- Consumes: existing `emit(payload: ArmsCustomEventPayload)`, `UI_PERF_ARMS_GROUP`, `armsReporter` (module-level, already injected via `setUiPerfArmsReporter`).
- Produces:
  - `INPUT_LAG_REPORT_THRESHOLD_MS: number`(= 500)
  - `INPUT_LAG_SANITY_MAX_MS: number`(= 5000)
  - `UI_PERF_EVENT_INPUT_LAG: string`(= `"perf_ui_input_lag"`)
  - `shouldReportInputLag(args: { lagMs: number; isProgrammatic: boolean; isComposing: boolean }): boolean`
  - `recordInputLag(params: { lagMs: number; textLength: number; isProgrammatic: boolean; isComposing: boolean; taskId?: string }): void`

- [ ] **Step 1: write the failing tests**

Append to the import block at the top of `packages/ui/test/uiPerfArmsTelemetry.test.ts` (merge with the existing same-source imports):

```ts
import {
  INPUT_LAG_REPORT_THRESHOLD_MS,
  INPUT_LAG_SANITY_MAX_MS,
  UI_PERF_EVENT_INPUT_LAG,
  recordInputLag,
  shouldReportInputLag,
} from "@/lib/uiPerfArmsTelemetry.js";
```

Append after the last `describe(...)` at the end of the file:

```ts
describe("input lag - shouldReportInputLag", () => {
  it("低于阈值不上报", () => {
    expect(
      shouldReportInputLag({
        lagMs: INPUT_LAG_REPORT_THRESHOLD_MS,
        isProgrammatic: false,
        isComposing: false,
      }),
    ).toBe(false);
  });

  it("超过阈值上报", () => {
    expect(
      shouldReportInputLag({
        lagMs: INPUT_LAG_REPORT_THRESHOLD_MS + 1,
        isProgrammatic: false,
        isComposing: false,
      }),
    ).toBe(true);
  });

  it("超过哨兵上限不上报", () => {
    expect(
      shouldReportInputLag({
        lagMs: INPUT_LAG_SANITY_MAX_MS + 1,
        isProgrammatic: false,
        isComposing: false,
      }),
    ).toBe(false);
  });

  it("程序化改写即使超阈也不上报", () => {
    expect(
      shouldReportInputLag({
        lagMs: INPUT_LAG_REPORT_THRESHOLD_MS + 1000,
        isProgrammatic: true,
        isComposing: false,
      }),
    ).toBe(false);
  });

  it("IME 组合态即使超阈也不上报", () => {
    expect(
      shouldReportInputLag({
        lagMs: INPUT_LAG_REPORT_THRESHOLD_MS + 1000,
        isProgrammatic: false,
        isComposing: true,
      }),
    ).toBe(false);
  });
});

describe("input lag - recordInputLag", () => {
  it("超阈上报,payload 字段正确", () => {
    const reporter = makeReporter();
    setUiPerfArmsReporter(reporter);
    recordInputLag({
      lagMs: 642.7,
      textLength: 1280,
      isProgrammatic: false,
      isComposing: false,
      taskId: "t1",
    });
    expect(reporter.calls).toHaveLength(1);
    expect(reporter.calls[0]).toMatchObject({
      name: UI_PERF_EVENT_INPUT_LAG,
      group: UI_PERF_ARMS_GROUP,
      value: 643,
      properties: {
        lag_ms: 643,
        text_length: 1280,
        task_id: "t1",
      },
    });
  });

  it("不满足上报条件时静默", () => {
    const reporter = makeReporter();
    setUiPerfArmsReporter(reporter);
    recordInputLag({
      lagMs: 100,
      textLength: 5,
      isProgrammatic: false,
      isComposing: false,
    });
    expect(reporter.calls).toHaveLength(0);
  });

  it("无 reporter 时不抛", () => {
    clearUiPerfArmsReporterForTest();
    expect(() =>
      recordInputLag({
        lagMs: 9999,
        textLength: 10,
        isProgrammatic: false,
        isComposing: false,
      }),
    ).not.toThrow();
  });
});
```

- [ ] **Step 2: run the tests, confirm they fail**

Run: `pnpm --filter @spark/ui exec vitest run test/uiPerfArmsTelemetry.test.ts`
Expected: FAIL - `shouldReportInputLag`/`recordInputLag`/`UI_PERF_EVENT_INPUT_LAG` etc. are not exported.

- [ ] **Step 3: implement the telemetry layer**

Append at the end of `packages/ui/src/lib/uiPerfArmsTelemetry.ts` (after `clearStreamStallTracking`):

```ts
// 输入框卡顿:在 Lexical update listener 内测「单次输入处理耗时」(getEditorMarkdown+onChange 同步段)。
// 与 stream_stall(输出侧)区分:此为输入侧。只上报超阈卡点,事件量最小。
export const UI_PERF_EVENT_INPUT_LAG = "perf_ui_input_lag";

// 保守起点:只抓最严重卡顿。可据线上分布往下收紧。
export const INPUT_LAG_REPORT_THRESHOLD_MS = 500;
// 超此值大概率是断点调试/标签页挂起/设备休眠唤醒,丢弃避免污染分布。
export const INPUT_LAG_SANITY_MAX_MS = 5000;

// 判定抽成纯函数便于单测:程序化改写(粘贴/setText/mention/历史回填)与 IME 组合态
// 都不算打字卡顿,即使耗时超阈也跳过。
export function shouldReportInputLag(args: {
  lagMs: number;
  isProgrammatic: boolean;
  isComposing: boolean;
}): boolean {
  if (args.isProgrammatic || args.isComposing) {
    return false;
  }
  return (
    args.lagMs > INPUT_LAG_REPORT_THRESHOLD_MS &&
    args.lagMs <= INPUT_LAG_SANITY_MAX_MS
  );
}

export function recordInputLag(params: {
  lagMs: number;
  textLength: number;
  isProgrammatic: boolean;
  isComposing: boolean;
  taskId?: string;
}): void {
  if (
    !shouldReportInputLag({
      lagMs: params.lagMs,
      isProgrammatic: params.isProgrammatic,
      isComposing: params.isComposing,
    })
  ) {
    return;
  }
  const lagMs = Math.round(params.lagMs);
  emit({
    name: UI_PERF_EVENT_INPUT_LAG,
    group: UI_PERF_ARMS_GROUP,
    value: lagMs,
    properties: {
      lag_ms: lagMs,
      text_length: params.textLength,
      // 草稿态无 taskId,留空与其它 ui_perf 事件口径一致。
      task_id: params.taskId,
    },
  });
}
```

- [ ] **Step 4: run the tests, confirm they pass**

Run: `pnpm --filter @spark/ui exec vitest run test/uiPerfArmsTelemetry.test.ts`
Expected: PASS (8 new cases all green, existing cases unaffected).

- [ ] **Step 5: commit**

```bash
git add packages/ui/src/lib/uiPerfArmsTelemetry.ts packages/ui/test/uiPerfArmsTelemetry.test.ts
git commit -m "feat(ui): perf_ui_input_lag 埋点 telemetry 层(判定纯函数+上报)"
```

---

### Task 2: component wiring - tag programmatic updates, time and report in TextContentPlugin

**Files:**
- Modify: `packages/ui/src/LexicalChatInput.tsx`

**Interfaces:**
- Consumes: Task 1's `recordInputLag`; Lexical `editor.isComposing()`, the update listener callback's `tags: Set<string>`, `editor.update(fn, { tag })`.
- Produces: module-level constant `PROGRAMMATIC_UPDATE_TAG = "zcode-programmatic"` (used only within this file, no external consumers).

Note: this task's changes are Lexical runtime wiring; update behavior is unstable under jsdom, so **no component unit tests**; the decision logic is already covered by Task 1's pure-function tests. This task uses `pnpm typecheck` + `oxlint` as its verification gate.

- [ ] **Step 1: add the programmatic update tag constant**

Append to the constant area at the top of `LexicalChatInput.tsx` (near `const CHINESE_SLASH_ALIAS = "、";`):

```ts
// 程序化改写(setText/mention 插入/历史回填等非用户敲键的 editor.update)统一打此 tag,
// 输入卡顿埋点在 update listener 里见到该 tag 即跳过,避免把批量改写误判为打字卡顿。
const PROGRAMMATIC_UPDATE_TAG = "zcode-programmatic";
```

- [ ] **Step 2: tag all programmatic editor.update calls**

Change the `editor.update(() => { ... })` calls in the following functions to the tagged form `editor.update(() => { ... }, { tag: PROGRAMMATIC_UPDATE_TAG })`. Modify these functions' `editor.update` calls one by one:

1. `replaceEditorText` (around line 134)
2. `replaceEditorWithSkillMention` (around line 161)
3. `replaceEditorWithSlashCommandMention` (around line 189)
4. `appendEditorFileMention` (around line 216)
5. `appendEditorPlainText` (around line 247)

Example (`replaceEditorText`; the others similarly add `, { tag: PROGRAMMATIC_UPDATE_TAG }` after the closing `})`):

```ts
function replaceEditorText(editor: LexicalEditor, text: string) {
  editor.update(() => {
    const root = $getRoot();
    root.clear();

    // Lexical getTextContent() 用 \n\n 分隔段落，对称处理防止换行翻倍
    for (const line of text.split("\n\n")) {
      const paragraph = $createParagraphNode();
      if (line) {
        paragraph.append($createTextNode(line));
      }
      root.append(paragraph);
    }

    root.getLastChild()?.selectEnd();
  }, { tag: PROGRAMMATIC_UPDATE_TAG });
}
```

Note: the `editor.update` around line 696 in `LeadingChineseSlashAliasPlugin` (which normalizes the Chinese enumeration comma to `/`) **is also a programmatic insertion**; add the tag there too:

```ts
      editor.update(() => {
        if (!isCollapsedSelectionAtEditorStart()) {
          return;
        }

        const selection = $getSelection();
        if (!$isRangeSelection(selection)) {
          return;
        }

        selection.insertText(STANDARD_SLASH_TRIGGER);
      }, { tag: PROGRAMMATIC_UPDATE_TAG });
```

- [ ] **Step 3: time and report inside TextContentPlugin**

Replace `TextContentPlugin` (around lines 397-427) with the version below. Changes: add `recordInputLag` to the top `import`; inside the listener callback wrap `getEditorMarkdown + onChange` with `performance.now()`, read `tags` and `editor.isComposing()`, compute `lagMs` and hand it to `recordInputLag`. `taskId` is passed in via a new optional prop.

First append to the file's import area (near `import { logger } ...`):

```ts
import { recordInputLag } from "./lib/uiPerfArmsTelemetry.js";
```

Then replace `TextContentPlugin`:

```tsx
function TextContentPlugin({
  onChange,
  taskId,
}: {
  onChange?: (text: string) => void;
  taskId?: string | null;
}) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    if (!onChange) {
      return;
    }

    return editor.registerUpdateListener(
      ({ dirtyElements, dirtyLeaves, editorState, prevEditorState, tags }) => {
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
          return;
        }

        // 输入卡顿计时:包住「全量序列化 + onChange 同步重渲染」这段处理热点。
        const startedAt = performance.now();

        const nextText = getEditorMarkdown(editorState);
        const previousText = getEditorMarkdown(prevEditorState);
        if (nextText === previousText) {
          return;
        }

        onChange(nextText);

        const lagMs = performance.now() - startedAt;
        // 程序化改写与 IME 组合态不算打字卡顿(判定在 recordInputLag 内统一短路)。
        recordInputLag({
          lagMs,
          textLength: nextText.length,
          isProgrammatic: tags.has(PROGRAMMATIC_UPDATE_TAG),
          isComposing: editor.isComposing(),
          taskId: taskId ?? undefined,
        });
      },
    );
  }, [editor, onChange, taskId]);

  return null;
}
```

- [ ] **Step 4: pass taskId to TextContentPlugin**

The `LexicalChatInput` component already has a `taskId` prop (around line 804, `taskId: string | null`). In the JSX (around line 945) pass it to the plugin:

```tsx
          <TextContentPlugin onChange={onChange} taskId={taskId} />
```

- [ ] **Step 5: type check**

Run: `pnpm typecheck`
Expected: PASS, no new type errors.

- [ ] **Step 6: lint**

Run: `pnpm --filter @spark/ui lint`
Expected: PASS (no new warnings; the `editor.update` second-argument object form complies with oxlint rules).

- [ ] **Step 7: regression unit tests**

Run: `pnpm --filter @spark/ui exec vitest run test/uiPerfArmsTelemetry.test.ts test/lexicalChatInputEnter.test.ts`
Expected: PASS (telemetry tests and the existing Lexical Enter behavior tests are both unaffected).

- [ ] **Step 8: commit**

```bash
git add packages/ui/src/LexicalChatInput.tsx
git commit -m "feat(ui): 输入框卡顿接线 perf_ui_input_lag(打程序化 tag+计时上报)"
```

---

## Self-Review

**Spec coverage:**
- Event `perf_ui_input_lag` + `ui_perf` group → Task 1 Step 3.
- Measurement point in `TextContentPlugin` wrapping getEditorMarkdown+onChange → Task 2 Step 3.
- Threshold 500 / sanity cap 5000 → Task 1 constants.
- Only synchronous duration measured, paint not tracked → Task 2 Step 3 (`performance.now` at both ends, no rAF).
- IME excluded (`editor.isComposing()`) → Task 2 Step 3 + Task 1 decision.
- Programmatic rewrites excluded (update tag) → Task 2 Step 1/2 + Task 1 decision.
- Failure only warns → reuse `emit()` (existing implementation, called directly by Task 1).
- Fields value/lag_ms/text_length/task_id → Task 1 Step 3 + test assertions.
- No model/text content/mention count → confirmed absent from the payload.
- Decision extracted into a pure function with unit tests → Task 1.
- No heavy component E2E → Task 2 note.
- Root unchanged → neither task touches `Root.tsx`.

**Placeholder scan:** no TBD/TODO; every code step gives complete code.

**Type consistency:** `shouldReportInputLag` / `recordInputLag` parameter names (`lagMs`/`textLength`/`isProgrammatic`/`isComposing`/`taskId`) are consistent across the Task 1 definition, the Task 2 call site and the test assertions; the event name constant `UI_PERF_EVENT_INPUT_LAG` is uniform throughout; the tag constant `PROGRAMMATIC_UPDATE_TAG` is defined and used within Task 2.
