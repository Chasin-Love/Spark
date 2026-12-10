# Todo143: Align Model Config Checkbox Colors with System Components

Status: implemented with local verification/review complete. On 2026-09-12 the user authorized implementation and an MR.

## Requirements and Boundaries

- The input-type and model-capability checkboxes follow the system Checkbox colors: checked uses `border-primary bg-primary text-primary-foreground`; unchecked uses `border-input-border bg-input`.
- In Zai dark, checked is a white box with a black check; in light, a black box with a white check; the border no longer follows the check's inverse color.
- Keep the 16px box, 12px Check glyph, and the outer option button's background feedback, personal-override border, size, click and keyboard semantics. Text stays force-selected and cannot be unselected.
- The indicator box stays a non-interactive decorative element; no interactive Checkbox nested inside the existing button, no changes to global components or model config/save logic.

## Verification and Review

- First add a computed-style comparison against the system Checkbox in the real-component browser fixture, covering Chinese light mobile width, English dark desktop width, checked/unchecked and plain/personal-override options.
- Keep the click, keyboard single-toggle, outer highlight and text-lock assertions; inspect screenshots, run related unit tests, typecheck, lint and architecture check.
- Mac Electron / real-phone remote are not re-run in full for this pure color change; the browser fixture does not masquerade as native full-chain verification.

Root cause: the original `border-current` became the check color via `text-primary-foreground`, inverting border and fill. The fix only settles the indicator box's semantic colors.

## Results

- TDD: the new color assertions failed in both cases on the old implementation; after the fix, the two color/interaction cases plus Todo141's four editor cases passed in a batch **6/6**, related unit tests **51/51 passed**.
- `pnpm typecheck` (including desktop E2E types) and `pnpm lint` passed; lint has the existing 42 warnings, 0 errors. Architecture check 0 violations, `git diff --check` passed.
- Inspected `/tmp/forge-provider-settings-batch/selected-{390,1200}-0.png`: dark/light boxes and checks match the system components. Linux's current Chinese fonts are incomplete, so some glyphs are missing in the Chinese screenshots; font visual acceptance is not claimed passed, which does not affect the executed color, size and interaction assertions.
- Review: production code has only one shared indicator box class branch change; both call categories are covered, with no new state, events, IO, protocol, persistence or model capability changes. Outer personal override, text lock, button keyboard semantics and the check glyph are unchanged; no interactive control nested.
- Mac Electron / real-phone shared-host not re-run; this item is a shared UI color fix and does not change the desktop continuous / mobile replayable links.
