# Ghost cursor overlay multi-display visibility (window follows the target display)

## Problem

The ghost cursor's overlay was originally **one** borderless window covering the union of all displays (`ComputeDisplayUnion()`).
macOS enables "Displays have separate Spaces" by default (`com.apple.spaces spans-displays`
unset / false), so a window spanning multiple displays only appears on **the display where it covers the most area**; the part of the canvas on the other displays
never gets shown at all.

Measured (2026-10-10, main display 1512×982 + external 2560×1440 on the left): the union window is
`[-2560,-458, 4072×1440]`, appearing only on the external display; all of CUA's action feedback on the laptop display (glide, ripple,
focus-rect, keyboard cue) is never visible, while native `ghostState().shown` still reports `true`. On a single display the union
is just that display, so the problem only appears with multiple displays plus the default Spaces setting.

## Decision

The overlay stays a **single window**, but the window frame changes from "the entire union" to "**the display where the current feedback point is**":

1. Before each feedback lands on a global DIP point (pointer move, click ripple, focus-rect, display configuration change),
   first compute the `NSScreen` containing that point; if it differs from the window's current frame, `setFrame` to that display.
2. When switching frames, reuse `ScreenParamsChanged`'s position-preserving logic: first read the dot/bloom positions back to global DIP
   against the old frame, then map them to the new content-local coordinates after the switch.
3. When a point lands on no display (races like a display just unplugged), fall back to the nearest display, then to the main display, without throwing.
4. The coordinate system is unchanged: layer writes still go through `GlobalDipToContent` (converted against the `g_window.frame` origin),
   and the flip reference for CG global coordinates→NS global coordinates is still the main display height.

### Known cost

A cross-display glide jumps once at the display boundary: after the window switches to the new display, that stretch of animation path on the old display is outside the window. CUA actions
usually land inside a single target window; cross-display moves are rare, so this is acceptable.

## Second root cause: the flip reference wrongly used the key window's display

After the window-following fix, the real machine still reproduced "clicking the search box on the external display shows no cursor, while scrolling in the map area does". The cause: when converting between CG
global coordinates (top-left origin) and NS global coordinates (bottom-left origin), the flip reference height was taken from
`NSScreen.mainScreen`. Its semantics are **the display where the key window is**, not the main display at origin (0,0): when focus is on
the external display it returns 2560×1440, so the reference went wrong from the main display's 982 to 1440 and all feedback shifted down by 458px. The top stretch of the external display
fell outside the overlay window, so clicks on the top search box were invisible while the lower map area was visible.

Decision: all flips, frame read-backs, and fallback frames uniformly use `PrimaryScreenFrame()` (the first display of `[NSScreen screens]`,
i.e. the main display). CG global coordinates are already based on the main display's top-left corner. The problem depended on which display had focus;
earlier live cases passed only because focus happened to be on the main display at the time.

### Rejected option

"One overlay window per display" would preserve cross-display animation, but show/hide, z-order, the occlusion probe's exclusion of the overlay itself
(`g_window_server_id`), and the capture toggle would all have to become multi-window; the change surface and risk are clearly larger.

## Invariants

- The feedback point's display matches the overlay window frame: `ghostState().windowFrame` equals that display's
  frame (CG global DIP, top-left origin).
- The dot's screen position is unchanged across the frame switch (no jump).
- The overlay window identity (window number) is unchanged, so the occlusion probe's self-exclusion logic needs no change.

## Verification

- Source contract: the window frame no longer comes from `ComputeDisplayUnion()`; `MoveGhostTo` / ripple / focus-rect /
  `ScreenParamsChanged` all go through `EnsureWindowOnScreenForGlobalDip` first.
- live (`SPARK_CUA_LIVE_NATIVE=1`): `ghostMove` to the center of each active display, asserting
  `windowFrame` equals that display's bounds.
- Real machine: with multiple displays and default Spaces, the cursor is visible to the eye on both displays (screenshots do not capture this window, default
  `NSWindowSharingNone`).
