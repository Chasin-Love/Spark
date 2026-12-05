# Browser Use end-of-turn automatic screenshot spec

> Status: implemented, formal desktop/phone E2E still to be added.
> Date: 2026-07-15.
> Related: `docs/browser-use/2026-07-10-browser-use-spec.md`,
> `docs/conversation-session-case-catalog.md`、
> `docs/testing/conversation-session-e2e-coverage-matrix.md`。

## 1. Product goal

If and only if a Browser API tied to a specific page was successfully called through the Node REPL in this turn, after the turn completes normally the current active tab is captured automatically
and shown as a separate end-of-turn image block. Whether this turn explicitly returned an image through `nodeRepl.emitImage(...)`
does not affect the end-of-turn automatic screenshot; an explicit image is a tool result, while the automatic screenshot is the final state of the page at turn end, and the two have different semantics.

The automatic screenshot is not model output and is not fed back into the provider context. It is a conversation
display fact persisted by the CLI/runtime, and desktop `desktop-continuous` and phone `web-remote-replayable` read the same fact.

## 2. Confirmed boundaries

| Dimension | Conclusion |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Trigger source | only a Browser API successfully executed inside the Node REPL whose response meta is tied to a specific tab |
| Not counted as a trigger | `agent.browsers.list()`, documentation, capability queries, failed calls |
| Existing explicit image | does not skip the automatic screenshot; the explicit image stays in the original tool result, and the end of the turn still appends the final-state screenshot of the current active tab |
| Tab choice | re-read the browser tabs on completion and capture only the tab with `active=true`; this `active` is the effective active given by main (including background fallback), and is not equal to "currently visible in the UI" |
| Turn terminal state | attempted only on normal completion; Stop, cancel and failure all skip |
| Display position | last in the content area of the same turn: after the final assistant/Website preview cards and the file diff summary, before the message action bar; not attached back to existing tool cards |
| Display style | reuses the image rendering logic, size, left alignment, rounded corners, border hugging the image and large image viewer of Node REPL tool result screenshots |
| Failure policy | skip silently, and log with the service/runtime logger, when the browser is closed, no live tab remains in scope, the screenshot fails, or it is still over budget after compression; when a live tab remains in scope this row is not taken, and effective active is necessarily non-empty |
| Model context | the automatic screenshot does not enter message history/provider content and adds no model tool call |

## 3. State and sequence

```text
Node REPL Browser API success
  -> turn-local marker { browserId, generation, tabId }
  -> 后续模型/工具继续运行
  -> final assistant text 持久化完成
  -> normal turn completion boundary
       ├─ 没有 qualifying browser marker -> skip
       ├─ list tabs 无 active tab（scope 内已无存活 tab）-> skip + debug log
       └─ screenshot(active tab)，不受本轮显式 emitImage 影响
            ├─ failed / invalid -> skip + warn/debug log
            └─ success
                 -> 超过 Node REPL 展示预算时先缩放/转码
                 -> 压缩后仍超预算 -> skip + warn log
                 -> persist turn-tail screenshot fact
                 -> desktop continuous delta
                 -> TurnComplete
                 -> mobile replayable snapshot 可恢复同一图片块
  -> browser turnEnded cleanup
```

The screenshot must become a persisted fact before `TurnComplete`, and the `turnEnded` cleanup still runs in the finally after the main turn completes/fails.
It must not cleanup first and then try the screenshot, and the renderer must not call the Browser API ad hoc after seeing completed.

The order of persisted rows cannot be taken directly as the final layout order of the completed UI. The Website preview card is derived from the final assistant
body, and the file diff summary is aggregated from the turn header; the renderer must place the automatic screenshot after this same-turn content:

```text
final assistant text
  -> Website / file preview cards
  -> per-turn file diff summary
  -> browser turn-end screenshot
  -> copy / feedback / fork / retry / timestamp actions
```

This reordering applies only to display rows with `source=browser_turn_end`; ordinary tool result images and the
`turnTailBoundary` marker keep their existing positions, and no global reordering by UI type is done.

## 4. Layering and multi-client constraints

- Browser API usage detection and the final screenshot are the CLI/runtime's responsibility; desktop main and the relay do not own turn state.
- Browser execute keeps going through the existing `BrowserControlPort` and the shared-host attachment, and adds no phone Agent/runtime.
- A remote workspace keeps carrying `workspaceIdentity`, `remoteSessionId` and `clientMode` along the existing request; association must not be by
  `workspacePath` alone.
- Desktop continuous receives the new end-of-turn fact directly; phone replayable recovers through the delta, gap or snapshot of the same CLI event log/projection,
  and the replayable stitching rules must not spread into the desktop chain.
- The automatic screenshot belongs only to the session/turn that initiated the Browser API; switching the active UI across sessions does not change ownership.

## 5. Data and security budget

- Images accept only a strict `image/*` MIME and valid base64, keeping the count and per-image budget of `node_repl_images`; when the raw screenshot
  exceeds the per-image budget, it must first be scaled/transcoded by the existing `ImageProcessorPort` before the display fact is built, and the persistence budget must not be relaxed directly.
- The Browser screenshot source image is PNG. When both the source size and byte budget are met it is kept directly; when only the bytes exceed the budget, one more attempt at an original-size optimized PNG is allowed.
  If that candidate still does not meet the budget, the compression state must enter JPEG one way: first, at the largest available size constrained by `maxDimension`, try quality
  `80 / 60 / 40 / 20` in turn, then shrink step by step by `75% / 50% / 25%` and repeat the JPEG
  qualities, and only last take the existing low-quality, small-size JPEG fallback. After entering the JPEG branch, quantized PNG or a shrunk
  PNG must not be tried again, to avoid returning a low-resolution PNG first when a larger-size JPEG could still meet the budget.
- Display data uses a strict schema; an unknown/corrupt payload fails closed, and does not fall back to showing `[Attached image/png: MCP image]`.
- Logs do not record image base64, page body or the full URL query/hash; the high-frequency call marker uses `debug`, a single automatic screenshot failure uses
  `warn`, and a normal skip uses `debug`.
- fork/compact/cold resume only copy or restore already persisted end-of-turn facts, and do not take screenshots again.

Compression candidate state machine:

```text
PNG source
  ├─ 原始 PNG 满足尺寸与字节预算 -> original PNG
  ├─ 原尺寸优化 PNG 满足预算     -> optimized PNG
  └─ 原尺寸优化 PNG 仍超预算
       -> JPEG-only
            ├─ 最大可用尺寸 × quality 80 / 60 / 40 / 20
            ├─ 75% × quality 80 / 60 / 40 / 20
            ├─ 50% × quality 80 / 60 / 40 / 20
            ├─ 25% × quality 80 / 60 / 40 / 20
            └─ aggressive JPEG fallback
```

Representative combinations are pruned by invariants, with no full permutation of tab, turn and client mode:

| Case    | Setup                              | Action            | Assertion                                         | Evidence              |
| ------- | ---------------------------------- | ----------------- | ------------------------------------------------- | --------------------- |
| BTA-C01 | PNG original already meets size and byte budget | `prepareForModel` | bytes, MIME and size unchanged, strategy=`original` | adapter unit |
| BTA-C02 | PNG original over budget, original-size JPEG can meet it | `prepareForModel` | outputs `image/jpeg`, width and height unchanged, no shrunk PNG returned | adapter unit |
| BTA-C03 | PNG original and original-size JPEG both over budget | `prepareForModel` | later candidates stay `image/jpeg`, shrunk by the existing ratios until within budget | adapter unit |
| BTA-C04 | JPEG, GIF, WebP input | `prepareForModel` | keeps the existing format entry and failure contract | existing adapter unit |

## 6. Acceptance

1. Browser API success + normal end: one active tab screenshot appears after the same-turn Website/file preview and file diff summary, before the message action bar.
2. Explicit `emitImage` in this turn: the tool result keeps the explicit image, and after the final answer the active tab automatic screenshot is still appended separately.
3. Documentation only, browser discovery, capability or failed calls: no screenshot is appended.
4. Stop/cancel/failure, no live tab left in scope, screenshot failure: the conversation terminal state is unaffected, with no blank placeholder.
5. After refresh, cold recovery and a phone replayable snapshot, the screenshot is still at the same turn end and appears only once.
6. The screenshot keeps the existing Node REPL image style: left aligned, border hugging the actual image, no horizontal overflow on desktop and narrow phone screens.
7. When the same session calls the Browser API over several consecutive turns, each turn does its own detection, screenshot and persistence; the previous turn's screenshot or cleanup
   must not suppress the next turn. When the raw PNG of a complex page exceeds the display budget, it must still display normally after compression.
8. After the original-size optimized PNG exceeds the budget, later persisted candidates can only be JPEG; if the original-size JPEG already meets the budget, the image width and height must not be reduced.
9. Whole session in the background (the side pane not expanded, or that browser tab not selected): the end-of-turn screenshot is still appended by the rules above. The renderer
   reports only `attachGuest({ active: false })` in the background, which does **not** amount to the "no live tab" of item 4: main's
   effective active fallback guarantees that as long as a live tab remains in scope, `tabs.list()` has exactly one `active`, see
   the "system effective active fallback" (系统 effective active 回退) section of `2026-07-12-browser-tab-selection-activation-spec.md`.

## 7. Large image viewing interaction

Node REPL tool result screenshots and automatic end-of-turn screenshots must reuse the same renderer-only large image viewer, adding no
conversation fact, protocol field or persisted state:

```text
缩略图
  -> 单击
  -> 全屏遮罩 + 当前图片按视口等比适配
       ├─ 单击图片或遮罩空白 -> 关闭
       ├─ 单击右上角关闭     -> 关闭
       └─ Escape              -> 关闭
```

- Desktop, the ordinary Web and the phone `/remote` use the same interaction; phone replayable only restores the original image fact,
  and does not sync the overlay switch state.
- The large image keeps the original aspect ratio, and its maximum width and height cannot exceed the current viewport; at least 96px of viewer safe space is reserved in the height direction,
  so the image does not fill the window and then compete with the close button and the desktop title bar for the top-right corner; wheel zoom, dragging or panning is not supported.
- The thumbnail keeps the contract of left alignment, a border hugging the image and no horizontal overflow on narrow screens; opening the large image must not change the layout of the original tool block or the end-of-turn block.
- The thumbnail entry, the top-right close button and Escape must all be accessible; after closing, focus returns to the triggering thumbnail.
- A multi-image result opens by the clicked image, the overlay shows only the current image, and the image data stays consistent with the original `node_repl_images` fact.
- The close button on Windows desktop must sit below the native `titleBarOverlay` and leave extra spacing toward the inside of the viewport;
  the position prefers the real `titlebar-area-height` of the Window Controls Overlay, and must not, because of DPI or Spark page zoom,
  fall back into the hit area of the native close button. The maximum height of the Windows large image must also subtract the title bar safe height on both the top and bottom,
  so that there is at least 8px between the image top and the close button bottom; it is not enough to move only the button while keeping the original image height. macOS, Linux,
  the ordinary Web and the phone `/remote` do not inherit this Windows safe area.
