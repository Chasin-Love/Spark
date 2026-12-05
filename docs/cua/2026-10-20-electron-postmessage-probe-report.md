# Windows Input Dispatch: electron Direct Chromium Host PostMessage Reachability Probe Report

> Status: forensics complete (2026-10-20). Plan: [S4 Implementation Plan §7](./2026-10-19-windows-input-s4-plan.md).
> Probe script: `packages/spark-cua/scripts/windows-electron-postmessage-probe.mjs`.
> Raw evidence: `test/fixtures/reports/electron-postmessage-probe-2026-10-20T02-27-01.json`
> (3 postures × 3 repeats, journal oracle + focus forensics).

## 1. Purpose and Method

This batch verifies the reachability of Chromium element left-click delivered directly via PostMessage to the element center.
This repo's older forensics (2026-10-17, commit 61c51031ee, four-round baseline) showed coordinate clicks
`post_message:sent` but the counter unchanged. Re-forensics under the current primitive form is needed
before deciding whether to adjust the direct Chromium matrix gate.

Methodology aligned with the scroll probe (S4 plan §5): no product path written first; use the **current full-form
product primitive** (`postMessageClickAsync`: deepest-child resolution + NoActivateGuard +
burst DisabledHwndGuard + 35ms dwell pacing + per-root queue) for re-forensics on the real chain.
Chain: dist helper (dev pipe) + broker + `ax_native.node` direct primitive calls;
fixture is `harness-electron` (`--force-renderer-accessibility`); the oracle goes through
journal (DOM MutationObserver → loopback POST, independent of the UIA/CDP readback channel).

Three postures (3 repeats each, btn-increment element-center screen coordinates):

| Posture | Preparation | Question verified |
| ---- | ---- | ---------- |
| bg   | Focus sentinel holds foreground, checkpoint rechecks target non-foreground | Background reachability (target scenario) |
| occl | Sentinel holds foreground + borderless topmost window (240×160) covering the button area | Reachability under occlusion (acceptance variant scenario) |
| fg   | Target window itself in foreground (control group) | Rules out the "delivery itself broken" explanation |

## 2. Conclusion Summary

| Posture | Consumed (counter +1) | Primitive ok | Focus events |
| ---- | ------------------ | ------- | -------- |
| bg   | 3/3                | 3/3     | 1 (target pid, first click, see §4) |
| occl | 3/3                | 3/3     | 0        |
| fg   | 3/3                | 3/3     | 0        |

**Verdict: on electron (direct Chromium host), PostMessage left-click is reachable in background,
and reachable under occlusion.** The element-center direct-delivery path lands as planned, no shrink needed.

## 3. Relationship to the 10-17 noop Forensics (Overturn Claim)

The 10-17 four-round noop (at 61c51031ee) **no longer represents current behavior**. The differences between
that primitive form and the current one (git archaeology): `DisabledHwndGuard`'s posted_burst being enabled for all hosts was
introduced on 10-18 when fixing focusViolation (before that, during bursts the WebView host event handler could
SetForegroundWindow self-activate/self-disturb); per-root queue and pacing constant consolidation
(kInputPacing) was introduced on 10-19 when splitting locks. This probe round, on the current HEAD (the 40dbe6d0d9 line),
consumed 9/9; the new round's evidence governs: the matrix gate's judgment that "direct Chromium delivery always drops"
is falsified by this; the element diversion path bypasses that gate (diversion precedes matrix judgment), and the coordinate path's matrix gate stays unchanged (the coordinate path's behavior is separately regression-verified).

## 4. Chromium Async Self-Activation Residual (The Real Focus Contract)

Real-machine matrix forensics (2026-10-20, stably reproduced over multiple rounds): on the electron direct host, in the **unoccluded**
background posture, the first PostMessage element click is accompanied by 1 focus event from the target pid:
Chromium/Electron's async click handler explicitly calls `SetForegroundWindow(self)`;
`WS_EX_NOACTIVATE` cannot block an explicit self-foreground, and consumption can lag delivery by tens of milliseconds; the EnableWindow
shield likewise only protects until the delivery function returns. Under the occluded posture (TopMost window covering the button area),
activation is rejected by the Windows foreground lock, zero events.

**Handling (user decision 2026-10-20)**:
`ExecutePostMessageClick` (ax_win.cc) does a conditional correction at the end of settle: only when all three conditions
hold (an original foreground exists, it is not the target itself, and the foreground has just been grabbed by the target) does it use
AttachThreadInput borrowing the foreground lock token to restore the original foreground with two deliveries (12ms interval). That is **post-hoc restore, not prevention**: the grab transient event itself cannot be avoided.

**Matrix acceptance criteria (registered exemption)**: for electron's post_message path cell,
focus events ≤1 and a non-target final state (restore succeeded) count as correct behavior; more than 1 event or a final state still
held by the target counts as a violation as before.

**Honestly registered known residual (red light kept)**: the press_gated / hover_gated cells' final state
is still held by the target (restore failed): gated controls run a ≥15ms timer after the click, so consumption
lags the 50ms settle single-point detection window, and single-point restore cannot cover it. The bounded polling form (100ms×6
detection window) measurably covers that timing, but made the occluded cell's event shape unstable (one round emitted events),
and was rolled back per the user decision; polling is not traded for stable cells.

## 5. Inputs to Implementation

1. Trigger surface (user adjudication): only direct Chromium top-level hosts
   (`Chrome_WidgetWin_` / `CefBrowser` prefixes; Electron matches);
   embedded hosts (WebView2/Tauri, `has_chromium_descendant`) are **not** diverted,
   keeping the UIA ladder.
2. The plan acceptance row "webview occluded cell" is corrected per the template: the webview element cell keeps path=ax,
   the occluded variant cell hangs on electron.
3. Pre-delivery validation (N7 increment) lands per plan §7-2.

## 6. Final Acceptance Results (2026-10-20 Real-Machine Matrix)

- **Occluded variant cell `click_counter_element_occluded` (this batch's acceptance target)**: stably
  all green: delivered + `path=post_message` + attempts carrying the
  `chromium_element_downgrade` marker + zero focus violations (baseline-
  2026-10-20T02-56-43 / 02-58-15 / 03-29-22 multiple rounds);
- **Normal element cell `click_counter_element`**: delivered + post_message path,
  1 focus event + final state restored → passes under the registered exemption;
- **press_gated / hover_gated**: delivered + post_message path, but final state still
  held by the target (§4 residual) → honest red light kept under supervision;
- Remaining cells (coordinate/double-click/right-click family) behave as before the change.
