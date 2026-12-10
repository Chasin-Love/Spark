# S4.4 Scroll Background Feasibility Probe Report

> Status: evidence collection complete (2026-10-19). Plan: [S4 plan §5-1](./2026-10-19-windows-input-s4-plan.md).
> Probe script: `packages/spark-cua/scripts/windows-scroll-postmessage-probe.ps1`.
> Raw evidence: `test/fixtures/reports/scroll-probe-2026-10-19T17-45-53Z.json` (34 combinations ×
> 5 hosts, collected throughout with `backgroundHeld=true`).

## 1. Purpose and Method

S4 plan §5 requires separately verifying the real reachability of background wheel messages and the SB code family.
The existing fixture hook cannot prove that real apps consume these messages, so a probe must collect evidence before integration.

The method reuses the S3 gtk3 probe: a controlled fixture + a state-file oracle (`scroll_offset=N`)
+ the offset delta before and after each delivery per combination. Before each delivery the probe console is brought to the foreground and
`GetForegroundWindow ≠ target root window` is verified (retried 8 times under a foreground posture; all combinations are bg=true),
so that the conclusion is about **background reachability** and not foreground behavior.

Combination matrix: 5 hosts (wpf / winui3 / winforms / qt6 / gtk3) × 7 combinations:

| Combination | Target HWND | Message |
| ---- | --------- | ---- |
| root_vsb_line / root_vsb_page | Root window | WM_VSCROLL + SB_LINEDOWN×3 / SB_PAGEDOWN×1 |
| child_vsb_line | Deepest child window at viewport center | WM_VSCROLL + SB_LINEDOWN×3 |
| sbar_vsb_line | Child window control with class name `ScrollBar` | Same as above (no_target if the host has none) |
| vsty_vsb_line | Window with the WS_VSCROLL style bit (including root) | Same as above |
| root_wheel / child_wheel | Root window / deepest child window | WM_MOUSEWHEEL (delta=-120×3, lParam=center screen coordinates) |

## 2. Summary of Conclusions

| Host | SB family → root window | SB family → child window | Wheel family | Verdict |
| ---- | -------------- | -------------- | ------ | ---- |
| wpf | **Consumed** (line 3→48, page 1→96) | Consumed (same as root, single HWND) | Ignored | SB family reachable in background |
| winui3 | **Consumed** (line 3→48, page 1→100) | Ignored (delivery to DesktopChildSiteBridge has no effect) | Ignored | SB family reachable in background (root window target only) |
| winforms | Ignored | Ignored | Ignored | Background scroll unreachable (see §3) |
| qt6 | Ignored | Ignored | Ignored | Background scroll unreachable |
| gtk3 | Ignored | Ignored | Ignored | Background scroll unreachable |

(Values are scroll_offset deltas; the wpf hook has LINE=16px, PAGE=96px, and the winui3 hook
has LINE=16px, PAGE=100px. 3×16=48 and 1×96/100 match the consumption semantics.)

## 3. Key Findings

1. **The SB family is reachable in background for "hosts that explicitly handle WM_VSCROLL"**: consumption by wpf/winui3
   depends on the fixture-side hook (WPF `HwndSource.AddHook` / winui3 `SetWindowSubclass`
   translating WM_VSCROLL into ScrollViewer.ChangeView). A real WPF app must explicitly handle
   WM_VSCROLL to consume it, and delivering to a window that does not handle it is the same as ignoring. Product integration: **deliver the SB family to the
   root window**; the reachable surface = host-side explicit handlers.
2. **A winui3 child window target is structurally invalid**: the UI content of winui3 lives on the
   `DesktopChildSiteBridge` child HWND, and WM_VSCROLL delivered to the root window is reachable through the subclass translation,
   while delivery to the child window is ignored. **The target must be the root window** (in contrast to wpf with a single HWND).
3. **The wheel family fails entirely (N1 shrinks)**: 5 hosts × 2 targets all ignored. The background wheel message
   attempt in S4 plan §11-N1 **shrinks per the evidence**. It does not land as a product path, and the scroll background surface =
   the SB family.
4. **The SB family is also unreachable on winforms/qt6/gtk3**: WinForms AutoScroll uses the non-client
   scroll bar (WS_VSCROLL style bit; the vsty combination disproved "delivering to a styled window is enough");
   qt6/gtk3 custom-draw scrolling does not take Win32 scroll bar messages. Scroll on the three hosts stays in the foreground
   (physical lane + SendInput wheel), and the matrix records it as is.
5. **Fixture oracle channel gap (fixed)**: the `lbl-scroll-offset` of wpf/winui3
   previously did not enter the state file (only on the UIA tree label, and scroll events did not trigger publishing), so
   neither the probe without a helper nor the matrix state-file channel could read it. It is now aligned with the winforms/qt6 shape
   (publish synchronously where the label updates + initial value into the state dict), and the fixture has been rebuilt.

## 4. Integration Decisions (three tiers by evidence)

| Tier | Host | Route |
| -- | ---- | ---- |
| Integrate (SB family to root window) | wpf / winui3 | broker scroll intermediate tier: deliverable → WM_VSCROLL/HSCROLL×amount (amount=message count) |
| Structurally unavailable | winforms / qt6 / gtk3 | not_sent → D1 automatically escalates to foreground (physical lane SendInput wheel) |
| Matrix always drops | Chromium direct host / embedded | the classification matrix wheel column is already marked dropped → escalate to foreground (existing convention) |

- `element_index` targets keep the existing `element_scroll` (UIA ScrollPattern) as the first choice;
  the intermediate tier only moves coordinate raw routing to the background (the auto fallback order is unchanged).
- Horizontal scroll: the probe has no horizontal oracle control; verify after the fixture gains horizontal capability in the matrix assertion phase
  (SB_LINELEFT/RIGHT is the same family as vertical, expected to get the same verdict; recorded as an item to verify, not a conclusion).

## 5. Matrix Round Addendum After Integration (2026-10-20)

Real-device evidence after product integration and E1 batch 1 assertions landed (baseline-2026-10-19T22-42 /
22-50 / 22-54 rounds); three items are added under the "shrink by measured result" principle:

1. **The qt6 a11y scroll has a focus side effect**: `scroll_element_a11y` on qt6 takes the
   SetScrollPercent path with focus_events=1 (UIA scroll steals focus).
2. **The winui3 a11y scroll also has the focus side effect** (22-55-14Z full round):
   focus_events=2. The background scroll semantics of UIA ScrollPattern do not hold on winui3 either.
3. **The wpf a11y scroll anchor has no valid screen point** (same round): the bounds of the `scrolltarget` Group
   are off screen below the fold, and the tool layer resolveTarget rejects it ("target did not
   resolve to a screen point").
   In sum: **scroll_element_a11y is withdrawn on all three hosts**. The background
   scroll semantics of UIA ScrollPattern are not proven on the existing fixture hosts (two constraints, geometry or focus), and cells will be added after
   evidence is collected per host. Backgrounding of coordinate routing (scroll_background_delivery) is not
   affected (the SB family does not depend on element screen points).
4. **Fold-line geometry constraint**: the scroll containers and sliders of wpf/winforms are below the fold line of outer scrolled
   content (bounds y values exceed the grid domain, raster projection unreachable). The corresponding cells of the two hosts are not carried in this batch
   (to be added after fixture pre-scroll/reflow), and are not forced.
5. **Bind observation carries no image**: the runner coordinate endpoint calculation needs the `image_size` of an image snapshot
   (the bind observation lacks that field). Slider drag cells change to a self-contained image snapshot projection
   (endpoint = at 5%/90% of element bounds).
