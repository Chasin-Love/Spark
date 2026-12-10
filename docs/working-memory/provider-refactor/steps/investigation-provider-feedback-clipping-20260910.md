# Provider Banner Clipping: Pro Runtime Investigation

> 2026-09-10. Status: the original image was not reproduced and the root cause is unconfirmed; this must not be marked fixed. This round only diagnosed; no product code was modified.

> Later user ruling: skip this item for now. Keep the investigation record; do not continue implementation or make it a completion prerequisite for other Todos this round; this round's todo summary is in [Todo107](./todo-107-provider-settings-feedback-enablement-and-template-links.md).

## Original symptom

On the Air, the lower half of the connection-test success banner was missing while the model row stayed visible; below it sat another model's testing banner at the same time. Original attachment: clipboard screenshot `d51e6f7f-bf4e-4753-bdbd-87056848d5b3.png`.

## Actual investigation

- The Pro had no running Spark, so Electron was started from an existing dev build and CDP connected. Its build turned out older, unusable as same-version validation against the Air.
- Only the renderer resources were extracted from the Air's current installer and this actual frontend was loaded in a temporary directory on the Pro. No source code or original build was replaced. The Host remained the Pro's original build, with account/config DTO inconsistencies, so this served only for frontend layout diagnosis, not full same-version acceptance of the app.
- Both Electrons were 41.0.3 and both macOS 26.6.2; the Air is M4, the Pro is M5. GPU compositing and Metal were both enabled on the Pro.
- Temporary success / pending states were injected through the existing `ProviderDetailFeedbackBoundary` Context, without calling model APIs or saving Provider config; the model row's temporary isTesting state was also set to reproduce the original image's spinner animation. The list position was temporarily adjusted so the model row sat below the banner.
- Checked two/three banners, removing the middle banner, window resizing, scrolling and the model row transform. Recorded ancestor overflow, z-index, bounds and compositing layers.
- The two banners measured 44 CSS px high each with 8 px spacing, 96 px in total; they sat inside the detail panel bounds, and the banner viewport's z-index was 20. The compositing layer reasons included BackdropFilter, but that is not evidence it caused the fault.
- Across 12 consecutive rounds of banner/scroll changes, 68 screencast frames arrived; 12 sampled frames were saved and frames 0/3/6/9/11 manually inspected; the original image's missing lower half never appeared. Every round's DOM hit check at the banner bottom found no occlusion by the model row.
- The system screencapture still returned `could not create image from display` after the user woke the Pro; screen recording permissions and security settings were not modified. CDP screenshots/frame capture worked but cannot substitute for the unobtained system screen evidence.

## Conclusion and next step

Under these reproduction conditions, no ordinary CSS stacking or parent-container overflow was found cutting the banner in half. This conclusion neither denies the user's screenshot nor fully rules out layout problems under other timing/device conditions.

"backdrop-filter and GPU compositing producing a paint anomaly" remains only a candidate, with no before/after comparison proving it; it is forbidden to claim it as the root cause or to add z-index / remove blur directly as a verified fix.

The next step is to connect CDP when the Air truly reproduces it, recording the banner rect, compositing layers and a screen image at the same moment, then run single-variable comparisons affecting only in-memory styles (for example removing blur, disabling the related animation). The Air currently has no debug port, so the user must confirm before a restart; tasks must not be interrupted unilaterally.

## Temporary evidence

- Local `/tmp/pro-banner-stress-evidence.json`: per-round geometry and hit results.
- Local `/tmp/pro-banner-frame-0.png` through `11.png`: sampled frames.
- Local `/tmp/pro-banner-row-spinner.png`: the model row and banner spinning simultaneously.
- Local `/tmp/forge-banner-stress.cjs` and `/tmp/forge-pro-banner-cdp.cjs`: diagnostic scripts, not formal tests or production code.

The above are temporary diagnostic files, not permanent regression evidence; a repeatable formal case must still be left when a fix is implemented.
