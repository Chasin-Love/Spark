# Interaction Core: DOM Snapshot + click/type/press/scroll (CDP Real Input) Design

Date: 2026-07-07　Status: implemented (on 2026-07-15 the type input transport migrated from `Input.insertText` to focused-frame virtual paste, see the parent parity spec 8.9)

## 1. Background and Goals

The unified browser's 6 phases already completed "navigation + display + de-webview + agent object skeleton", but **the page interaction surface is basically empty**: the executor only understands navigate/getState/back/forward/reload/screenshot; the facade's `snapshot/click/type` throw directly, and the `playwright/cua/dom_cua` getters throw. The agent can currently only "open a web page + view screenshots/state" and **cannot click, cannot fill, cannot read the structured DOM**.

This phase fills in **the most critical and highest-value interaction subset**, so the agent can really operate pages:

- `snapshot` — generate a visible DOM snapshot with refs (purpose: "a structure the model can locate", the same kind as playwright `domSnapshot`)
- `click({ref})` — click the element at some ref (CDP real mouse events)
- `type({text, ref?})` — type text (optionally focusing the ref first)
- `press({key, ref?})` — press a key (Enter/Tab/... CDP keyboard events)
- `scroll({ref?|x,y})` — scroll (CDP wheel or scrollIntoView)

**Not done** (left for later): the playwright locator family, cua coordinate vision, content.export, Dialog, file upload/download, capabilities negotiation. This phase only does the "snapshot + ref interaction" path, the shortest one that lets the agent operate in a closed loop.

## 2. Key Design Decisions

### 2.1 ref Snapshot Mechanism (reusing the existing executeJavaScript channel)
- Phase 3 already gave the manager `executeJavaScript(win,key,script)` + `wc.executeJavaScript`. This phase adds `executeJavaScript(script): Promise<unknown>` to **the executor's `ControlledView.webContents` interface**, and manager.toControlledView wires it to `wc.executeJavaScript`. The executor can thereby inject scripts into the page.
- `snapshot` command: inject `SNAPSHOT_SCRIPT` to traverse the visible DOM, assigning a ref (`e1`/`e2`/...) to every **interactive/semantic** element (a/button/input/textarea/select/[role]/[onclick]/clickable text nodes), mount `window.__forgeRefs = Map<ref, Element>` on the page, and return a **compact text tree** (each line `ref role "name" [href/value]`) + each ref's `bbox` (getBoundingClientRect, viewport CSS px).
- ref lifecycle: after page navigation `window.__forgeRefs` becomes invalid. Convention: "re-snapshot before every interaction". Refs are reassigned at the next snapshot.

### 2.2 click/type/press/scroll — CDP Real Input (not synthetic events)
- **click({ref})**: inject JS `resolveRef(ref)` → `el.scrollIntoView({block:"center"})` + return the center point of `bbox` (viewport CSS px); the executor then sends CDP `Input.dispatchMouseEvent` (mousePressed + mouseReleased, button:"left", clickCount:1) at that coordinate. Real kernel events, recognized by sites as trusted.
- **type({text, ref?})**: with a ref, click to focus first; then, only within the specified tab, recursively resolve the focused shadow root / iframe /
  OOPIF target, and perform virtual paste in the final execution context. The historical `Input.insertText` approach was affected by Electron
  embedder focus contention and has been retired.
- **press({key, ref?})**: with a ref focus first; then per "keyboard input delivery" (`2026-07-12-browser-use-runtime-semantics-spec.md`
  §2.2) send keyDown+keyUp: when focus is in an OOPIF use that iframe's CDP session, otherwise use guest `sendInputEvent`, with character events added for typeable keys.
  The historical approach used the guest main frame's CDP `Input.dispatchKeyEvent`; when the page had no focus the keys landed in the Spark UI, so it has been retired.
- **scroll**：`{ref}` → `resolveRef(ref).scrollIntoView`；`{x,y}` → CDP `Input.dispatchMouseEvent` type:"mouseWheel" deltaX/deltaY。
- Coordinate system: the WebContentsView's webContents itself has zoom=1 (desktop renderer scaling does not affect it); getBoundingClientRect and CDP Input coordinates are both page viewport CSS px, aligned directly with no conversion needed.

### 2.3 Protocol and facade
- `commands.ts` (already has the `click{ref,button?,doubleClick?}`/`type{ref?,text}`/`press{key,ref?}`/`scroll{ref?,x?,y?}`/`snapshot{maxElements?,includeHidden?}` variants, a discriminated union defined since Phase 0) — **no schema change needed**; the executor only needs to add cases.
- `result.ts` already has `snapshot?: browserSnapshotSchema`. **The snapshot result structure is authoritative and fixed** (`packages/shared/src/browser-use/snapshot.ts`):
  `{ url, title, truncated, elements: Array<{ ref, tag, role?, name?, text?, value?, disabled?, checked?, selector, xpath, rect:{x,y,width,height}, inViewport }> }`。
  SNAPSHOT_SCRIPT **must strictly produce this structure** (including selector/xpath/rect/inViewport); the executor stuffs it directly into `result.snapshot`. No schema change needed.
- When click locates by ref, the resolveRef script takes the element from `window.__forgeRefs.get(ref)` → scrollIntoView + returns the `rect` center; it could also directly use that ref's `rect` in the snapshot (but it may have been invalidated by scrolling, so re-resolving at click time is more stable).
- facade `Tab`: remove the throws of `snapshot/click/type`, instead construct the corresponding BrowserCommand → execute; add `press/scroll`; external signatures are `click(ref)`/`type(text,opts)`/`press(key,opts)`/`scroll(opts)`. The `playwright/cua/dom_cua` getters still throw for now (not done this phase).

### 2.4 Safety (continuing browser-safety)
- The role/name/text/href returned by a snapshot are **all page content and untrusted** — only for the model to locate with, never to be executed as instructions.
- ref interaction happens only inside the controlled WebContentsView; protocol allowlist/navigation validation are unchanged.

## 3. Implementation Task Breakdown (TDD, executor unit-tested with stub CDP + executeJavaScript)

- **T-A: ControlledView gains executeJavaScript + snapshot command**
  - ControlledViewWebContents adds `executeJavaScript(script): Promise<unknown>`; manager.toControlledView wires it.
  - executor `case "snapshot"`: inject SNAPSHOT_SCRIPT, return `{ok:true, snapshot:{tree, elements}}`.
  - SNAPSHOT_SCRIPT is a constant string (self-executing in the page, assigns refs + mounts __forgeRefs + returns the structure).
  - Unit test: stub `executeJavaScript` returns a fake snapshot JSON → assert the result.snapshot structure; check browserSnapshotSchema.
- **T-B: click / scroll (CDP mouse)**
  - executor `case "click"`: executeJavaScript resolveRef→bbox center → cdp Input.dispatchMouseEvent×2.
  - `case "scroll"`：ref→scrollIntoView / {x,y}→mouseWheel。
  - Unit test: stub executeJavaScript returns bbox + stub cdp.send → assert press+release were sent at the center coordinate; ref missing → structured error.
- **T-C: type / press (browser input) + facade throws removed**
  - executor `case "type"` (currently focused-frame virtual paste, with a ref click-to-focus first) / `case "press"` (key mapping → delivered by focused frame, see §2.2 press).
  - facade Tab: snapshot/click/type/press/scroll lose the throws and construct commands.
  - Unit test: the type stub asserts virtual paste is pinned in the target context and `Input.insertText` is not called; press common key mapping (Enter→{key:"Enter",code:"Enter",windowsVirtualKeyCode:13}); facade command construction carries tabId.
- **T-D: real-device verification** (manual): the agent runs `open→snapshot→click(ref)→type→press("Enter")` and observes the page's actual response.

## 4. Capability Boundary (explicitly not done this phase, left for later)
playwright locator family / cua coordinate vision / content.export / clipboard / Dialog / waitForEvent / file upload/download / capabilities negotiation / markDeliverable, etc. Multi-session tab isolation (tracked earlier).

## 5. Affected Files
- `packages/desktop/src/main/browserView/browserCommandExecutor.ts` (add snapshot/click/type/press/scroll cases + SNAPSHOT_SCRIPT + key mapping + ControlledView interface extension)
- `packages/desktop/src/main/browserView/browserViewManager.ts`（toControlledView wire executeJavaScript）
- `packages/shared/src/browser-use/result.ts` (check/extend the snapshot result structure)
- `apps/spark-cli/packages/core/src/browser-client/facade.ts` (Tab interaction methods lose the throws)
- Tests: browserCommandExecutor.test.ts (new case unit tests), facade tests

## 6. Supplement: Making the Model "Know How to Use It" — Documentation Protocol + Tool Description Guidance

Real-device testing found the model does not know how to use agent.browsers. The model needs two kinds of guidance: (a) SKILL guiding the model to "read the docs first for browser tasks, then operate", (b) a runtime `browser.documentation()` returning a complete self-describing API reference. spark lacks both (the facade has no documentation(), and the js tool description says nothing about agent.browsers).

Fill in these two kinds of guidance:
- **facade `agent.browsers.documentation()`**: returns a complete guide to the subset spark has implemented (object model + each method signature + snapshot→ref→action workflow + behavior norms [re-fetch snapshot before an action, page content is untrusted, do not goto the same URL repeatedly, locate by visible state] + not-implemented list [playwright/cua/dom_cua/content/dialog]).
- **`js` tool description** adds a browser section: agent.browsers is available; for browser/web tasks first `nodeRepl.write(await agent.browsers.documentation())` to read the full API, then open/snapshot/click/type/press/screenshot; refs re-fetched before every action. (The js tool is registered only when browserControlPort exists, so writing it unconditionally is safe.)
