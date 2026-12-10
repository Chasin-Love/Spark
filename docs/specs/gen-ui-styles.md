# Gen UI Unified Styles

## Goal and Boundaries

DESIGN.md is the target spec, with App native components as the size and state reference. Only the Gen UI
theme projection and visualize base assets change; App native components and the third-party MCP App standard projection are not modified.
Existing snippet class names keep working, and standalone HTML export and inline share the base CSS.

## Style Contract

- Body, buttons and forms use the host body tiers; h1/h2/h3–h6 use body +4/+2/+0;
  auxiliary text -2, tooltip -1, inline code -2. Chart author labels may keep a content-readability floor.
- Corners use independent sm/md/lg/xl tokens (default 4/6/8/12px), not derived by ratio.
  card/widget starts at xl, nesting steps down lg/md/sm; an ordinary wrapper adds no level.
  A control uses lg inside an xl or corner-less parent, md inside lg, and sm inside md/sm.
- card uses card/card-border; primary controls use App primary, while links and chart accents
  keep their own brand color. Ordinary selected buttons use the selected surface, not the brand color.
- btn defaults to outline; primary/secondary/ghost use the corresponding semantic colors.
  Default minimum height 28px, xs/sm/lg minimum heights 20/24/32px; disabled opacity 0.5.
  Size variants use compact line-height 1, and height may grow with font size and content; text bounds must stay inside the button,
  never clipped by a fixed height after zooming. Regression covers 14/18px font sizes, adjacent button
  boundaries and the visible focus outline.
- Ordinary input/select height 36px; compact sm/xs 28/24px. Use the input background,
  input-border/hover/focused and focused background, and placeholder uses the tertiary foreground.
  Textarea minimum 64px, padding 8px, keeping the native vertical resize ability.
- Checkbox 16px, supporting checked/indeterminate; Switch 32×18px, thumb 16px.
  Indeterminate hover keeps the primary background and contrast marker, not the unchecked hover.
  Standalone export without the host focused token uses a ring border, keeping focus distinct from hover.
  Range keeps the existing native behavior and geometry, unifying colors and disabled; no new Slider implementation.
- Keep the keyboard-visible focus, native select expand behavior, the 44px target for coarse-pointer and the
  editable-field minimum 16px anti-zoom rule. Full menu isomorphism is out of this scope.

## Single Source and Theme Sync

```text
App styles.css → Gen UI dedicated variable mapping → existing HostContext → guest root CSS variables
                                                   ↓
                                      visualize.css → author HTML controls
standalone export: the same visualize.css → light/dark defaults
```

Font sizes/corners use the MCP standard variables; dedicated colors use the `forge/genUiStyles` HostContext extension,
validated by the shared schema as Gen UI CSS variable keys and string values. The standard variable object of the SDK is a strict
enum and allows no custom keys. New variables live only in the Gen UI projection. Theme/font switching reuses the existing
root-attribute observation and HostContext paths, adding no cache, timer or state source. The size protocol,
sandbox registration, workspace identity, desktop continuous or mobile replayable chains are not modified;
while the phone currently has no Gen UI sandbox, the unsupported state is kept, and narrow-screen and touch rules stay effective at the content layer.

## Verification

### Corner Clipping of the Expanded Preview

The loading state shows a spinning loading icon and 「正在加载…」 (English "Loading…"), with text in
text-ui-base, and the icon hidden from assistive technology. Offline, error and other states show no loading icon.
The left of the expanded toolbar shows the existing DialogTitle when there is a content title; the fallback title is for accessibility
only and does not show 「交互视图」 (Interactive View). The title ellipsizes on one line and provides the full title, keeping the aria-labelledby
association of the Dialog; the right action buttons stay reachable, without modifying App native components or the inline toolbar.

The expanded content uses a top-layer popover, which the overflow-hidden of the outer Dialog cannot clip.
The Gen UI preview anchor must inherit the left, right and bottom corners of the Dialog, with the existing carrier layer syncing the corners and doing its own
overflow-hidden; the top meets the toolbar and stays square. When the Tweak panel shows, the content bottom
meets the panel and also stays square. Closing the panel restores the bottom corners without rebuilding the webview.
Regression checks the four corners of the carrier layer, the clipping and instance retention across panel toggles in real Electron.
App native Dialog and shared carrier-layer behavior are unchanged.

- Mapping unit tests: dedicated control tokens, full font-size/corner sets, font changes, missing-item fallback; the standard MCP
  projection stays unchanged.
- Real Electron regression: light/dark themes, 390/1100px, computed style after font changes;
  nested wrappers do not change corner levels; button variants, input focus/hover/disabled, checkbox
  checked/indeterminate, switch, native select and textarea; standalone export default styles.
- The existing Gen UI E2E checks of expand/collapse, copy, interaction states, height measurement and scrolling still hold.
- architecture, typecheck, lint, resource hash consistency and focused unit tests.

macOS is the run environment this time; the native select menu appearance on Windows/Linux is still decided by the system,
and needs visual acceptance on those platforms.

## Verification Evidence This Round

Theme/protocol/assembly/resource unit tests, 16 in total; standalone export vendor tests, 3. Real Electron
regression covered the themes, font sizes, widths and control states above; focus styles were verified through CDP
forced pseudo-classes of the active iframe, and touch styles through touch simulation of the standalone export iframe, which is not real-device acceptance.
The existing expand, copy, height-measurement, state-retention and offline-export regressions ran in the same test run.
Windows/Linux real machines, mobile Web Gen UI support and signed-in-account production verification are not included.
