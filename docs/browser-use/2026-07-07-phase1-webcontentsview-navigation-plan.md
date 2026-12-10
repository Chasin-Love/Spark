# Phase 1: main-side navigation capability implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `BrowserViewManager` + `executeBrowserCommandOnView` support back/forward/reload navigation commands, laying the groundwork for later human navigation IPC and agent multi-tab addressing. Pure main side, unit-testable, no UI.

**Architecture:** `back`/`forward`/`reload` are already in the `BrowserCommand` discriminated union, but the executor still returns `capability_unsupported`. This phase: extend the `ControlledView.webContents` abstraction with `goBack/goForward/reload`, implement these three commands in the executor (best-effort return of the latest state), then wire `browserViewManager.toControlledView` to the real `webContents.navigationHistory`.

**Tech Stack:** TypeScript、Electron 41 `WebContentsView`/`webContents.navigationHistory`、vitest。

## Global Constraints

- Comments and docs are written in Chinese (AGENTS.md).
- Import paths follow the absolute-path convention (matching the file's existing style).
- Commits follow Conventional Commits.
- Branch: currently `feat/browser-use-cdp`; do not commit directly to staging.
- Executor errors must be returned structured, never thrown (so the host<->main bridge gets a result).
- Navigation commands best-effort return the latest `state`; `goBack/goForward/reload` are fire-and-forget (Electron has no promise), so readState just takes the current value without blocking.

---

### Task 1: implement back/forward/reload in the executor + extend ControlledView

**Files:**
- Modify: `packages/desktop/src/main/browserView/browserCommandExecutor.ts`
- Test: `packages/desktop/test/browserCommandExecutor.test.ts`

**Interfaces:**
- Consumes: (none; this task is the starting point)
- Produces:
  - New `ControlledViewWebContents` methods: `goBack(): void`, `goForward(): void`, `reload(): void`
  - The executor returns `{ok:true, state}` for `command.method` of `"back"|"forward"|"reload"` (no longer `capability_unsupported`)

- [ ] **Step 1: write failing tests**

In `packages/desktop/test/browserCommandExecutor.test.ts`, add three stub methods to `webContents` in `makeView` and add three cases. Change `makeView` first:

```typescript
function makeView(overrides: Partial<{ cdpSend: (m: string, p?: unknown) => Promise<unknown> }> = {}): ControlledView {
  return {
    webContents: {
      loadURL: vi.fn(async () => {}),
      getURL: () => "https://example.com",
      getTitle: () => "Example",
      canGoBack: () => true,
      canGoForward: () => true,
      goBack: vi.fn(() => {}),
      goForward: vi.fn(() => {}),
      reload: vi.fn(() => {}),
    },
    cdp: {
      send: overrides.cdpSend ?? vi.fn(async () => ({ data: "iVBORw0KGgo=" })),
    },
  };
}
```

Add inside `describe("executeBrowserCommandOnView", ...)`:

```typescript
  it("back calls goBack and returns state", async () => {
    const view = makeView();
    const r = await executeBrowserCommandOnView(view, { method: "back" });
    expect(view.webContents.goBack).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    expect(r.state?.url).toBe("https://example.com");
  });

  it("forward calls goForward and returns state", async () => {
    const view = makeView();
    const r = await executeBrowserCommandOnView(view, { method: "forward" });
    expect(view.webContents.goForward).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
  });

  it("reload calls reload and returns state", async () => {
    const view = makeView();
    const r = await executeBrowserCommandOnView(view, { method: "reload" });
    expect(view.webContents.reload).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
  });
```

- [ ] **Step 2: run the tests to confirm they fail**

Run: `npx vitest run packages/desktop/test/browserCommandExecutor.test.ts`
Expected: the 3 new cases FAIL (back/forward/reload take the default branch and return `ok:false` `capability_unsupported`; and the `goBack` etc. stubs are not called).

- [ ] **Step 3: extend the ControlledView interface**

Add three methods to the `ControlledViewWebContents` interface in `browserCommandExecutor.ts`:

```typescript
export interface ControlledViewWebContents {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
}
```

- [ ] **Step 4: implement the three commands in the executor**

In `executeBrowserCommandOnView`'s `switch (command.method)`, after `case "getState"`, add:

```typescript
      case "back": {
        view.webContents.goBack();
        return done({ ok: true, state: readState(view.webContents) });
      }
      case "forward": {
        view.webContents.goForward();
        return done({ ok: true, state: readState(view.webContents) });
      }
      case "reload": {
        view.webContents.reload();
        return done({ ok: true, state: readState(view.webContents) });
      }
```

- [ ] **Step 5: run the tests to confirm they pass**

Run: `npx vitest run packages/desktop/test/browserCommandExecutor.test.ts`
Expected: PASS (existing cases + the 3 new cases all green).

- [ ] **Step 6: commit**

```bash
git add packages/desktop/src/main/browserView/browserCommandExecutor.ts packages/desktop/test/browserCommandExecutor.test.ts
git commit -m "feat(browser-use): implement back/forward/reload commands in executor (phase1)"
```

---

### Task 2: wire browserViewManager.toControlledView to real navigation

**Files:**
- Modify: `packages/desktop/src/main/browserView/browserViewManager.ts`
- Test: `packages/desktop/test/browserViewManagerDisplay.test.ts` (verifies the toControlledView mapping, if that test uses a fake WebContentsView)

**Interfaces:**
- Consumes: Task 1's `ControlledViewWebContents.goBack/goForward/reload`
- Produces: the `webContents` returned by `toControlledView` now maps `goBack/goForward/reload` to the real `wc.navigationHistory.goBack()`/`goForward()` and `wc.reload()`

- [ ] **Step 1: wire up toControlledView**

In `browserViewManager.ts`'s `toControlledView`, add three methods to the returned object's `webContents` (`wc` is `managed.view.webContents`):

```typescript
  private toControlledView(managed: ManagedView): ControlledView {
    const wc = managed.view.webContents;
    return {
      webContents: {
        loadURL: (url) => wc.loadURL(url),
        getURL: () => wc.getURL(),
        getTitle: () => wc.getTitle(),
        canGoBack: () => wc.navigationHistory.canGoBack(),
        canGoForward: () => wc.navigationHistory.canGoForward(),
        goBack: () => wc.navigationHistory.goBack(),
        goForward: () => wc.navigationHistory.goForward(),
        reload: () => wc.reload(),
      },
      cdp: {
        send: (method, params) => wc.debugger.sendCommand(method, params),
      },
    };
  }
```

- [ ] **Step 2: typecheck to confirm no type errors**

Run: `npx tsc --noEmit -p packages/desktop/tsconfig.main.json 2>&1 | grep -E "browserViewManager|browserCommandExecutor"`
Expected: no output (zero type errors in my two files).

- [ ] **Step 3: run the manager and executor tests to confirm no regressions**

Run: `npx vitest run packages/desktop/test/browserViewManagerDisplay.test.ts packages/desktop/test/browserCommandExecutor.test.ts`
Expected: PASS (all green).

- [ ] **Step 4: commit**

```bash
git add packages/desktop/src/main/browserView/browserViewManager.ts
git commit -m "feat(browser-use): wire toControlledView goBack/forward/reload to navigationHistory (phase1)"
```

---

## Self-Review

**1. Spec coverage**: this plan covers only the unit-testable subset of "navigation commands (back/forward/reload)" in spec section 10 phase 1. Phase 1 also contains "new navigation IPC + human navigation methods", which involves renderer/preload/main handler integration and is not purely unit-testable - split into a separate phase 1b plan (written when switching to UI), to keep this plan free of UI wiring. navigate is already implemented; devtools/executeJavaScript belong to the element-picker phase (phase 3).

**2. Placeholder scan**: no TBD/TODO; every step has complete code and commands.

**3. Type consistency**: the `goBack/goForward/reload` signatures agree in all three places (interface declaration = executor call = manager mapping = test stub), returning `void`. `readState`/`done` reuse the file's existing functions; no new names invented.

---

## Execution Handoff

The phase 1 plan is saved to `docs/browser-use/2026-07-07-phase1-webcontentsview-navigation-plan.md`. Two execution modes:

1. **Subagent-Driven (recommended)** - a new subagent per task, re-review between tasks, fast iteration
2. **Inline Execution** - batch execution within this session, checkpoint reviews

Which one?
