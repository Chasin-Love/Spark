# Windows CUA Indicator Shadow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the rectangular native shadow and CSS-clipped hard edges of the Windows CUA top indicator, keeping the visible card size and top position unchanged.

**Architecture:** `WindowsCuaOperationIndicator` keeps owning the single capture-excluded transparent `BrowserWindow`. The window explicitly disables the DWM shadow, wrapping the original visible card in a transparent safe area; positioning centers on the enlarged window but offsets the y coordinate with a top inset, keeping the card's top edge at work area `+12px`.

**Tech Stack:** Electron `BrowserWindow`, TypeScript, inline HTML/CSS, Vitest.

## Global Constraints

- Only the Windows native overlay changes; macOS, Linux, Web, phone and the CUA lifecycle state chain are untouched.
- The visible card keeps Chinese/English `234px`/`308px` width and `38px` height, its top edge at work area `+12px`.
- The transparent safe area is fixed at left/right `8px`, top `6px`, bottom `12px`; the window is Chinese `250px × 56px`, English `324px × 56px`.
- `BrowserWindow` must explicitly set `hasShadow: false`; shadows are drawn only by CSS.
- Keep `alwaysOnTop`, non-focusable, mouse pass-through, `setContentProtection(true)`, theme, i18n and reduced-motion behavior.
- See the regression tests fail on the old window geometry first, then change production code.
- Run targeted tests, `pnpm typecheck`, `pnpm lint` and `git diff --check` before finishing.

---

### Task 1: Let the transparent window host the single rounded CSS shadow

**Files:**

- Modify: `packages/desktop/test/windowsCuaOperationIndicator.test.ts`
- Modify: `packages/desktop/src/main/windowsCuaOperationIndicator.ts`

**Interfaces:**

- Consumes: `createWindowsCuaOperationIndicator(options)`, `indicatorCopy(locale)` and the existing `positionWindow()`/`loadContent()` lifecycle.
- Produces: a `BrowserWindow` with native shadow off, a transparent safe area, and the visible card position unchanged; no new cross-module interfaces.

- [ ] **Step 1: Write failing tests for the window shadow owner and geometry**

In the first active turn test, require:

```ts
expect(browserWindowOptions[0]).toMatchObject({
  alwaysOnTop: true,
  focusable: false,
  frame: false,
  hasShadow: false,
  resizable: false,
  show: false,
  skipTaskbar: true,
  transparent: true,
});
expect(windows[0]?.setBounds).toHaveBeenCalledWith({
  width: 250,
  height: 56,
  x: 2_435,
  y: 46,
});
const html = decodeIndicatorHtml(windows[0]?.loadURL.mock.calls[0]?.[0] ?? "");
expect(html).toContain("padding: 6px 8px 12px");
expect(html).toContain(
  "box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08), 0 6px 12px -6px rgba(15, 23, 42, 0.18)",
);
expect(html).not.toContain("box-shadow: 0 4px 12px");
```

Change the post-reactivation work area assertion to:

```ts
expect(windows[0]?.setBounds).toHaveBeenLastCalledWith({
  width: 250,
  height: 56,
  x: 835,
  y: 6,
});
```

- [ ] **Step 2: Run the tests and confirm they fail as expected**

Run:

```powershell
pnpm exec vitest run packages/desktop/test/windowsCuaOperationIndicator.test.ts
```

Expected: FAIL; the actual options lack `hasShadow:false`, bounds are still `236 × 40`, and the HTML still contains the old shadow.

- [ ] **Step 3: Write the minimal production implementation**

In `windowsCuaOperationIndicator.ts`, define the copy width as the visible card width and declare the safe area in one place:

```ts
const INDICATOR_CARD_HEIGHT = 38;
const INDICATOR_CARD_TOP_OFFSET = 12;
const INDICATOR_SHADOW_INSET = { top: 6, right: 8, bottom: 12, left: 8 } as const;

function indicatorCopy(locale: Locale): { text: string; width: number } {
  return locale === "zh-CN"
    ? { text: "Spark 正在操作电脑", width: 234 }
    : { text: "Spark is controlling your computer", width: 308 };
}

function indicatorWindowSize(locale: Locale): { width: number; height: number } {
  const { width } = indicatorCopy(locale);
  return {
    width: width + INDICATOR_SHADOW_INSET.left + INDICATOR_SHADOW_INSET.right,
    height: INDICATOR_SHADOW_INSET.top + INDICATOR_CARD_HEIGHT + INDICATOR_SHADOW_INSET.bottom,
  };
}
```

`positionWindow()` and `createWindow()` use `indicatorWindowSize()`; the y coordinate is:

```ts
y: Math.round(
  workArea.y + INDICATOR_CARD_TOP_OFFSET - INDICATOR_SHADOW_INSET.top,
),
```

BrowserWindow options gain:

```ts
hasShadow: false,
```

In the HTML, change to:

```css
body {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 8px 12px;
}
.indicator {
  width: 100%;
  height: 38px;
  box-shadow:
    0 1px 2px rgba(15, 23, 42, 0.08),
    0 6px 12px -6px rgba(15, 23, 42, 0.18);
}
```

The dark media query uses the spec's two-layer dark shadow. Add a Chinese comment explaining why: the old `1px` transparent margin clipped the CSS shadow, and the default DWM shadow caused a rectangular gray band.

- [ ] **Step 4: Run the targeted tests and confirm green**

Run:

```powershell
pnpm exec vitest run packages/desktop/test/windowsCuaOperationIndicator.test.ts
```

Expected: PASS, all Windows indicator tests pass.

- [ ] **Step 5: Run the repo gates**

Run:

```powershell
pnpm typecheck
pnpm lint
git diff --check
```

Expected: commands exit `0`; lint tolerates the repo's pre-existing warnings, but this change's files must add no new warning.

- [ ] **Step 6: Commit the implementation and restart local dev**

Stage only this task's two code/test files, excluding `.pnpm-store/` or `.tmp/`:

```powershell
git add -- packages/desktop/src/main/windowsCuaOperationIndicator.ts packages/desktop/test/windowsCuaOperationIndicator.test.ts
git commit -m "fix(cua): render natural Windows indicator shadow"
```

Stop the current `@spark/desktop dev:local-cli` process tree, then start the hidden dev process with these environment variables:

```powershell
$env:SPARK_CUA_DEV_ROOT = "C:\Users\dev\zcode-cua"
pnpm --filter @spark/desktop dev:local-cli
```

Expected: Electron main, desktop Host, `zcode.cjs app-server --stdio` and `C:\Users\dev\zcode-cua\dist\windows-helper.js` all present.
