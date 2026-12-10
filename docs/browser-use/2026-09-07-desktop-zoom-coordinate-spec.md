# Browser Use coordinate contract under Desktop zoom

Ticket: ZCT-2096856609784438784. Supplements the zoom boundaries of the responsive-browser-viewport spec; model visual recognition is not involved.

## Behavior

- In free-sizing mode, viewport, screenshot pixels, model coordinates and DOM coordinates all use the same CSS pixel unit.
- Layout compensation for a fixed-viewport guest happens only in the renderer, with the same formula for zoom-in and zoom-out: the webview layout scales by `1 / desktopZoom`, then composes back into the frame with `scale(desktopZoom)`. The guest's natural viewport therefore equals the target viewport whether or not CDP is attached. CDP metrics only fix the CSS viewport and screenshot DPR, without `scale`; mouse events are delivered as-is in CSS coordinates (from 2026-10-16; see "CDP idle detach 后页面变大变小" (Page grows and shrinks after CDP idle detach) below).
- When setting or replaying a fixed viewport, Main normalizes the guest page zoom to 1, avoiding any dependence on the order of renderer callbacks and Electron zoom propagation. When Desktop zoom changes, the renderer still resends the current viewport once, letting Main normalize the guest zoom again at the same serial boundary.
- After CDP idle detach, the next screenshot must restore metrics first, even if it is already in the viewport queue. The screenshot critical section itself is not equivalent to the viewport being restored; it must not requeue and wait on itself when reentered.
- Plain screenshots of a fixed viewport read Main's `guest.capturePage()` when the preview is shrunk or Desktop is zoomed in, then normalize to CSS size. The renderer reporting `surfaceScale=1` only states the preview layout ratio; it cannot prove the CDP raster covers the full viewport; clip / fullPage are still executed by CDP.
- The plain screenshot prepare layer must not exceed the host's visible window, and temporarily derives a Fit preview; this must also hold when the user chose 100% / 200%. Otherwise, under Windows high DPI, Chromium's guest raster clipping creates missing edges, which the later normalization would stretch as if the picture were complete. The temporary prepare layer does not modify the user's viewport or preview zoom preferences, and the original ratio is restored on release. Recording `unscaled` requests keep the original layout and the 100% surface contract.
- Keep the existing idle detach, guest lifecycle, workspace/session isolation and desktop-continuous / web-remote-replayable routing boundaries. Changes happen only on the shared guest execution side.

```text
Desktop zoom -> renderer: webview 布局 ×1/zoom + scale(zoom)   (自然布局 = viewport)
             -> viewport mutation -> CDP metrics(无 scale) + guest zoom=1
                                         |
CSS 输入 (x,y,delta) ----------------------v
                                  原样下发
                                         |
                                         v
                           Chromium -> 原 CSS 坐标事件

CDP idle detach -> 下一条截图 -> 恢复 Page / metrics / guest zoom
                                         |
                                         v
                     窗口内临时 Fit（保留用户偏好）
                                         |
                                         v
                      Fit < 1 或 Desktop zoom > 1
                            /                 \
                          是                   否
                          |                    |
                  native capturePage       CDP capture
                          |                    |
                          +--- CSS 尺寸归一 ---+
```

## Regressions

### CDP idle detach 后页面变大变小 (Page grows and shrinks after CDP idle detach) (2026-10-16)

Symptom: with the app zoomed in one step and the built-in browser in free sizing (including the 1280×720 brought by an Agent `newTab`), the page grows during every Browser Use operation and returns after about 1.5s of command idle. Normal mode is unaffected.

Root cause: the zoom-in layout compensation used to live only in the CDP metrics `scale`, and metrics is per-session state. The command-idle detach added to prevent UAF makes Chromium clear it; while idle, the guest falls back to the webview's natural layout (the renderer does no zoom-in compensation, guest zoom=1), and innerWidth becomes `viewport × desktopZoom`. The zoom-out step already did `1 / zoom` layout compensation in the renderer, so its two states agreed.

```text
修复前（zoom=1.1，viewport=1280）
  命令期  CDP attach -> metrics(1280, scale 1.1) -> innerWidth 1280
  空闲    idle detach -> metrics 清空 -> 自然布局 -> innerWidth 1408   <- 来回跳
修复后
  renderer: webview 布局 ×1/zoom + scale(zoom) -> 自然布局 innerWidth 1280
  命令期 / 空闲都是 1280；metrics 只固定 CSS viewport 与 DPR，不再带 scale
```

Standalone Electron 41.0.3 experiment (macOS, Retina): with layout `vw / z` + `scale(z)`, guest innerWidth equals vw at z=1.1 / 1.21 / 0.9, with the right and bottom edge color blocks complete and no blank; the old zoom-in layout got `vw × z` respectively. The 2026-07-22 conclusion "放大时 transform 只扩大 webview DOM 而 raster 留白" (when zooming, transform only enlarges the webview DOM and the raster stays blank) holds only for "adding transform without shrinking the layout", and does not apply to this scheme.

Unchanged: idle detach, the CDP restore barrier, guest zoom normalization, screenshot prepare/release and the `natural | emulated` distinction. With Desktop zoomed in, plain viewport screenshots still use native capture + CSS normalization (the existing guard against Windows tiled missing edges). `appliedViewportScale` and the mouse input multiplier are removed together with the metrics scale.

Regression: the zoom-coordinates E2E reads guest innerWidth/innerHeight each round after idle detach and before the first command; they must equal 1280×720; the manager unit test asserts the zoom-in metrics carry no `scale` and input coordinates get no multiplier; the UI unit test asserts the zoom-in webview layout is `1 / zoom` and the transform is `zoom`.

### Scale cleanup after guest replacement (CR-01)

> From 2026-10-16, metrics no longer carry scale; the scale state described in this section has been removed and is kept as history.

`appliedViewportScale` is a mirror of the CDP metrics installed on the current guest and must not survive across a guest replacement under the same logical tab. The normal background fallback installs a scale when the app is zoomed in; after the old guest is destroyed or replaced, a new guest using a natural viewport does not replay metrics, and the leftover scale would mis-send (300,200) as (330,220).

Clear the applied scale in `detachGuest` together with the fallback state. An old async mutation whose guest no longer matches keeps returning only, and must not clear the new guest's valid scale. Plain CDP idle reconnect reuses the existing metrics replay barrier, adding no new state or recovery mechanism.

```text
旧 guest + fallback scale=1.1 -> detachGuest 清理倍率 -> 新 guest 自然 viewport -> 输入原坐标
```

The manager regression covers direct replacement after fallback installation, the destroyed callback and a second CDP reconnect; before the fix, two tests mis-sent (300,200) as (330,220), and after the fix they pass. Real Electron reuses the zoom E2E, adding a regression where a normal-mode guest crashes, is rebuilt, returns to the foreground and is clicked. A macOS hidden guest may still keep its natural size, and an installed fallback may also be cleared by foreground restore, so the native E2E only proves the real rebuild and click path does not regress; it does not claim to fully reproduce the old scale leftover, which the manager targeted test proves. The original fixed-viewport, natural-screenshot and Windows fallback regressions remain.

2026-09-08 verification: 129 manager unit tests passed; macOS arm64 / Electron 41.0.3 native E2E 4 cases passed (run `desktop-e2e-20260908-055435-369`, 8 PNGs / 20 trusted clicks). The new scenario guest 2 → 3 kept viewport 368×573 / DPR≈2.2, and a click at (100,200) actually landed at (100,200). Artifacts are at `zoom-coordinates/guest-recovery.{json,png}` in that run. typecheck, lint (43 existing warnings), E2E type and fixture checks passed; Windows/Linux and mobile remote were not re-run this round, and the E2E still awaits manual review.

### Normal foreground natural-viewport screenshot (reproduced 2026-09-08 on macOS)

On real Spark dev / macOS at `4b9c4d51a0`, exiting free sizing and zooming the app out two steps (zoom≈0.826446) reproduced it via the product Node REPL's `tab.screenshot()`: the viewport was 508×855 before the screenshot, became 614×1034 during prepare, and returned to 508×855 after release. The page's media query moved the button center from (100,200) to (200,200); the trusted click at (200,200) after the screenshot missed, while (100,200) hit.

Root cause: a natural viewport has no CDP metrics fixing its logical size, yet it reused the emulated viewport's `1 / desktopZoom` guest layout expansion. After ready divided by the layout scale it looked matched, but the page had actually reflowed.

Main explicitly passes `viewportMode: natural | emulated` per the actual viewport state in the screenshot critical section. A normal foreground natural viewport still temporarily Fits to the requested size, but the guest does not expand and gets no inverse transform; free sizing and background fallback keep the emulated layout compensation. Old payloads missing the field keep the emulated behavior, and the recording unscaled contract is unchanged. Different viewport modes do not share a prepare lease, and ready must return the matching mode.

```text
Main viewport 状态 -> prepare(request.viewport, viewportMode)
  natural  -> 临时 Fit frame -> guest 原布局 -> capture -> release
  emulated -> 临时 Fit frame -> guest 缩放补偿 + CDP metrics -> capture -> release
```

The regression must go through the real Browser Use path, recording viewport / DPR / media query target positions before the screenshot, at the resize event and after release, checking the target's actual position in the PNG and the following trusted click. Natural mode keeps the original guest, zoom and user preferences. The existing free-sizing five-round zoom, normal background fallback and recording unscaled regressions keep running. This change only adds Main/renderer transient layout metadata; it does not change the Agent protocol, Host routing, mobile remote attachments or continuous/replayable boundaries.

This macOS arm64 / Electron 41.0.3 verification passed (run `desktop-e2e-20260908-042444-192`): the new natural-mode scenario kept viewport 531×815 throughout, with no screenshot-induced resize; the button stayed at (100,200), and PNG color blocks matched trusted clicks; the existing free-sizing five rounds and normal background fallback also passed, totaling 3 cases, 7 screenshots, 19 trusted clicks. 244 related unit tests, typecheck, E2E type check, lint (43 existing warnings) and fixture check passed. Evidence and platform boundaries: see [macOS 验证记录](../testing/browser-natural-viewport-macos-regression-2026-09-08.json). Windows/Linux, mobile remote and native recording were not re-run; the E2E stays pending.

### Normal-mode background fallback screenshot (2026-09-08 P2)

Background normal mode may keep a fallback viewport larger than the current window. Only limiting the prepare-layer size and passing Fit is not enough to enable responsive layout; the webview still shrinks with the container and ready cannot match the requested size. Every screenshot prepare must temporarily enable responsive layout and adopt `request.viewport`: Fit for plain screenshots, still 100% for recording. Release restores the original mode, logical size and preview preferences, keeping the same webview / guest and writing nothing to user settings.

```text
普通后台 tab + 缓存 viewport -> 小窗口 prepare
  -> 临时 responsive(request.viewport) -> Fit -> ready -> capture
  -> release -> 原普通模式 / 原偏好 / 同一 guest
```

The regression covers width-constrained and height-constrained component layout probes, and a real-Electron background normal tab's shrink-window screenshot and release; the existing free-sizing zoom E2E and recording unscaled unit tests keep running.

The temporary responsive layout is not the same as the user entering free-sizing mode: the normal background fallback's guest zoom is still managed by main's metrics lifecycle, and release must not restore it to desktop zoom. The component regression checks that prepare/release under a non-100% app zoom does not modify guest zoom; the native regression keeps CDP attached at 110% app zoom, does not reinstall metrics after release, and checks viewport, guest zoom and three consecutive trusted clicks.

The native reproduction also showed: when the normal fallback lacked the app zoom-in compensation, ready passed but the PNG color blocks still shrank to `1 / desktopZoom` of the coordinates. fallback metrics must read the app zoom from the guest's owning renderer, reusing free sizing's CDP scale and input-boundary conversion; first installation, idle reconnect and subsequent screenshots all stay consistent. App zoom-out adds no metrics scale, guest zoom stays 1, and returning to the foreground still clears the fallback and restores the natural layout.

1. The same guest switches across 100% -> 110% -> 100% -> zoom-out -> zoom-in, covering Fit / 100% / 200% / 50% previews; real trusted clicks on the fixed button centers (300,200), (600,400), (1000,600) all hit, and the error between PNG color-block centers and event coordinates stays within 1 CSS px.
2. Each round first waits for CDP idle detach, with a screenshot as the first command after reconnect: the PNG must be 1280×720, the page viewport 1280×720, guest zoom=1; screenshot content positions match click positions.
3. Unit tests cover mouse paths, wheel delta, tab isolation, zoom reset and detached screenshot restore order; real Electron E2E verifies Chromium's actual events and image pixels.
4. Run pnpm typecheck, pnpm lint and the affected unit tests; each platform's verification must state the version, DPI and actual execution scope, and must not treat historical verification as the current patch being verified.
5. The Windows native regression must verify both PNG content and trusted clicks; image size and DOM hit alone cannot prove a pass; each round saves the PNG, page coordinates, color samples and Electron/system/display scale info before asserting, and failing rounds keep their evidence too.
6. After the screenshot ends, the `preparing` layer must be gone, and the actual `responsiveScale` must be restored to the user's chosen 1 / 2 / 0.5; checking only the dropdown text cannot prove the release path completed. Recording unscaled layout and preference restore are still constrained by their unit tests.

## Windows supplementary regression

Reproduced on 2026-09-07 on Windows 11 x64 / Electron 41.0.3 with 125% system display scaling: 100% passed; at 110% the PNG size and click assertions passed, but CDP tiled the smaller native raster periodically and the third button center was white. The fix reuses the existing native capture + CSS normalization path and adds Desktop zoom-in to the selection condition, without adding screenshot retries or relaxing pixel assertions.

Red-light evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20260907150411437-p10372-00512ee1039753cb/zoom-coordinates/round-1.png`; the new `surfaceScale=1` unit test returned CDP's PNG before the fix and reads the native PNG after it. Each round's evidence is saved in the run artifact's `zoom-coordinates/`, including PNGs, page viewport/DPR/trusted events and native colors, platform, and Electron/Chromium/display scale metadata.

200% DPI + Desktop 110% also reproduced a native PNG of 2747×1584 (full size should be 2816×1584), and after normalization the button at x=1000 became about 1025. Chromium computes the guest compositing rect from the host viewport's inverse transform expanded by 30%, and content outside that range does not enter the raster. A standalone Electron experiment only changed the window width from 960 DIP to 1000 DIP, and the PNG width recovered from 2721 to 2816 with the height unchanged, confirming visible-range clipping. The prepare layer's width and height are capped at `100vw` / `100vh`, so Fit uses the canvas inside the visible window; coordinates are not compensated by resizing the user's window, delayed retries or non-uniform stretching.

Impact boundary: Main's plain-viewport screenshot selection and renderer's temporary screenshot prepare layer; no new protocol, host, runtime or persisted state. Mobile Web keeps the original preview when there is no native prepare request; remote-control requests are still routed by the existing attachments to the same desktop guest, without changing continuous / replayable semantics. Mobile remote and native recording E2E were not added this round; recording `unscaled` keeps its original branch behavior with unit-test protection.

## Windows P2 fix verification (2026-09-08)

This increment is based on `28f297339ad2126fdd92e0e69277e432be9ae95a`: the normal-mode background screenshot temporary layout, the guest zoom release boundary, and the fallback metrics zoom-in compensation. The old build's native red run `desktop-e2e-20260908-024203-610`: requested 1280×720; in a 960×600 window the actual webview was 960×552 with mode inactive, and prepare timed out at 3000ms.

| Windows display scale | Final build result | Artifact run ID |
| ---------------- | ------------------ | --------------------------------- |
| System native 125% | both cases passed | `desktop-e2e-20260908-025710-354` |
| forced 200% | both cases passed | `desktop-e2e-20260908-031302-774` |

Each level kept the original five rounds of app/preview zoom screenshots and clicks, plus one round of normal-background 960×600 window at 110% app zoom with prepare/capture/release, totaling 12 screenshots and 36 trusted clicks. In the new scenario, ready stayed 1280×720 and the three target color blocks were correct; after release the same guest, normal mode, guest zoom=1 and 1280×720 viewport were kept, with three consecutive clicks at max error 1px.

The new native scenario uses the production prepare/ready/release IPC directly, injects fallback metrics, then performs real native capture and CDP input; it does not mock DOM sizes or ready, but it does not represent the full-chain E2E of the manager fallback cache build-up either. The manager unit tests additionally cover first fallback, warm zoom-in, idle reconnect, reset/zoom-out, native path selection and input compensation. Machine-readable evidence: see [本次验证记录](../testing/browser-normal-fallback-windows-regression-2026-09-08.json).

340 related unit tests, `pnpm typecheck`, `pnpm lint` (43 existing warnings, 0 errors), E2E type and fixture checks passed. 100%/150% display scaling has only the previous commit's record below; macOS/Linux, mobile remote and native recording were not re-run this round. Web does not change layout without a native prepare; remote control still routes to the same desktop guest, and continuous/replayable boundaries are unchanged. Recording unscaled behavior is protected by existing unit tests. This case is still in manual-review/pending; the above coverage limits must be kept at merge/release.

## Windows verification matrix (2026-09-07, previous commit)

Windows 11 x64 (10.0.26200) / Electron 41.0.3 / Chromium 146.0.7680.80. All of the following are the same case with the final patch and hardening; each level has 5 rounds, 15 trusted clicks and 5 PNGs, totaling 20 rounds / 60 clicks. All PNGs and the guest viewport are 1280×720, page DPR=1, guest zoom=1, same guest throughout; max image color-block center error 0 px, max real-click error 1 px, and screenshot release and preview restore both passed.

| Windows display scale | Execution | Result | Artifact run ID |
| ---------------- | --------------------------------------- | ---- | --------------------------------- |
| 125% | system native display scale | PASS | `desktop-e2e-20260907-153516-455` |
| 100%             | Chromium forced device scale factor 1   | PASS | `desktop-e2e-20260907-153630-178` |
| 150%             | Chromium forced device scale factor 1.5 | PASS | `desktop-e2e-20260907-153744-604` |
| 200%             | Chromium forced device scale factor 2   | PASS | `desktop-e2e-20260907-153901-372` |

Per-round platform info, viewport, DPR, coordinate errors and PNG SHA-256 are committed in [机器可读验证记录](../testing/browser-zoom-windows-regression-2026-09-07.json). Raw PNG / JSON are in `packages/desktop/.e2e-artifacts/<run ID>/zoom-coordinates/`.

This patch's verification: 336 related unit tests, full `pnpm typecheck`, `pnpm lint` (43 existing warnings, 0 errors), E2E type check and case-local fixture check all pass. Type checking ran after temporarily isolating pre-existing, unrelated workspace changes; those changes are not part of this commit.

Coverage limits and merge/release checks: this round closes SG-01's Windows gap; Linux was not run, per this task's scope; macOS has only the historical baseline result below, so the current patch must not be marked as three-platform-passing on that basis. E2E stays in `manual-review/pending`, not yet in the automatic CI gate; merge/release records must keep these platform limits, and macOS/Linux must be re-run on those platforms before claiming they pass. Single-machine forced DPI is not equal to multi-monitor cross-screen testing.

## Historical baseline verification (2026-09-07)

The original branch `8a669c3b9279bf3bf55d2ae7adbe5239c7644b94`'s macOS arm64 / Electron 41.0.3 record: case-local model replay drives a real Node REPL -> Host/Main -> Chromium; a single guest ran 5 consecutive rounds of 0/+1/0/-2/+2, and all 15 trusted clicks under Fit/50% hit, max error 1 px; PNGs were all 1280×720 with consistent button pixel coordinates and guest zoom=1. 206 related unit tests, typecheck, lint (43 existing warnings), E2E type check and fixture check passed. This Windows patch has not been re-run on macOS.

## Windows execution

Set up case-local replay in PowerShell at the repo root; only model decisions are replayed - Electron / guest / compositor / CDP / trusted input all execute for real:

```powershell
$env:SPARK_E2E_MANUAL_REVIEW = '1'
$env:E2E_PROVIDER_HTTP_MODE = 'replay'
$fixtures = Join-Path (Get-Location).Path 'packages/desktop/test/e2e/fixtures/deepseek'
$env:E2E_PROVIDER_REPLAY_FIXTURE_PATH = "$fixtures/common.json,$fixtures/conversation-session/conversation-session-browser-zoom-coordinates.json"
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/browser-use/conversation-session-browser-zoom-coordinates.test.ts'
```

The DPI extended runs use `--force-device-scale-factor=1/1.5/2` on the same Windows-native Electron; they do not represent three machines with different physical DPI. You can place the temporary config below at `packages/desktop/.e2e-artifacts/browser-zoom-dpi.wdio.ts`, then run `pnpm --filter @spark/desktop exec wdio run ./.e2e-artifacts/browser-zoom-dpi.wdio.ts --spec <上述 spec>` (the spec above):

```typescript
import { config } from "../wdio.conf.js";
const scale = Number(process.env.SPARK_ZOOM_TEST_DPR);
if (![1, 1.25, 1.5, 2].includes(scale)) throw new Error("Expected DPI scale 1/1.25/1.5/2");
for (const capability of config.capabilities as Array<Record<string, any>>) {
  capability["wdio:electronServiceOptions"].appArgs.push(`--force-device-scale-factor=${scale}`);
}
export { config };
```

With an existing build of this branch, set `SPARK_E2E_SKIP_BUILD=1` and `SPARK_E2E_SKIP_AGENT_BUILD=1`; the renderer must be built with `VITE_SPARK_E2E_STORE_BRIDGE=1`. `pnpm typecheck`'s host output and the tsup bundle share `out/host`, so they must run serially with native E2E; if E2E runs after typecheck, rebuild tsup - the host bundle overwritten by tsc must not be reused.
