# Cloud content dialog acceptance record

Date: 2026-09-04. Case semantics source: `docs/cloud-content-dialog-plan.md` section 7, accepted cases.

## Coverage mapping

Latest close-button appearance convention (2026-09-11): since any Hero background cannot be inferred from the App theme, cloud content dialogs switch to a circular media-overlay button: black 50% opacity background, white icon, no border, black 65% on hover. The styling is scoped to cloud content dialogs; size, position, focus, close logic, and reporting are unchanged. Unit tests constrain the style scope; App E2E checks light/dark theme icon/no-border, real background, and hover/leave restore. The transparent ghost and light-outline records below only describe historical versions.

Close-button regression: 8 component unit tests and 13 macOS App E2E passed (`desktop-e2e-20260911081628031-p81577-df8067a6323428fc`); the real background is transparent by default, non-transparent on hover, and restores to transparent on leave. Type/E2E-type/architecture checks passed; lint 0 errors / 46 pre-existing warnings. Windows/Linux/phone real-device checks not added.

2026-09-11 final diagnosis (supersedes the two interim judgments below): a real window screenshot `Page.captureScreenshot({fromSurface:false})` reliably reproduces the square corner, while a default render-surface screenshot misses it. Hiding the iframe removes the dark patch; parent clip-path/mask and iframe corner radius have no effect; disabling DialogOverlay's backdrop-filter removes the dark patch. Interactive iframe dialogs keep only the translucent overlay and no background blur; other media/plain dialogs keep the original blur. The ineffective clip-path was removed and the Hero top corner radius kept. Regression verification must include a real window screenshot; DOM hits and default screenshots are not enough to accept this issue.

Final verification: A/B screenshots of the user's App native window no longer show the dark patch after disabling backdrop-filter; 13 unit tests across 2 files passed (interactive iframe blur off, plain image blur kept), and 12 isolated App E2E passed, run `desktop-e2e-20260911071241976-p81265-05dd209b62561d94`. typecheck/E2E typecheck/architecture checks passed; lint 0 errors / 46 pre-existing warnings. iframe permissions, the message protocol, and ZIP were not modified; Windows/Linux/phone real-device verification not added.

2026-09-11 appearance revision: cloud content dialogs show no outer border and keep the original corner radius and shadow; the Hero slot clips all media (including iframes) itself to the dialog's top corner radius, not relying on child resources for rounding. Dialog vertical scrolling and close interaction stay; the global Dialog, ZIP, and message protocol are untouched. Unit tests constrain the shell/clip styling; Marketing Touch App E2E verifies border, corner radius, and corner hit areas after a real iframe reaches ready.

Same-day feedback addition: the user's screenshot still shows a square remnant at the top corner; the previous round's DOM hit assertions did not prove the composited image has no overflow. The current user App has the corner-radius styles loaded, and CDP screenshots do not reliably reproduce the remnant, so a confirmed Chromium root cause cannot be claimed. The Hero slot gained an explicit clip-path using the same radius token, clipping the entire media compositing subtree; shell shadow and scrolling are kept. Verification must check the computed clip-path and real screenshots, not only overflow and hit-test.

Additional verification: after the current App hot update, the computed value is `inset(0px round 16px 16px 0px 0px)`, and a magnified light-theme top screenshot shows no square remnant; 12 unit tests and 12 isolated App E2E passed (`desktop-e2e-20260911070253834-p64345-205b3da8a5ba0a07`); typecheck/E2E typecheck/architecture checks passed; lint 0 errors / 46 pre-existing warnings. On-site user confirmation is still needed; a CDP screenshot is not proof that the user's original composited remnant is gone. Windows/Linux/phone real-device tests not added.

| Case      | Evidence                                                           | Scope                                                                                                              |
| --------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| CCD-01/02 | App pending preview + contentBundleCache/cloudContentService tests | HTTP JSON, real ZIP, hash/size, unpack URL, ready, cache hit and re-download after cache clear                     |
| CCD-03    | cache/service/preview unit + App bad-hash path                    | rejects bad resources, no iframe, keeps title/description/close, retry works after recovery to a valid scenario    |
| CCD-04    | media unit + App preview                                           | real image, WebM decode, Lottie canvas, iframe Replay; both themes; video reduced-motion/close pause, Lottie unit-test teardown |
| CCD-05    | description unit + App preview                                     | tag whitelist, dangerous URLs, nesting limit, Chinese/English, no horizontal overflow at 390px viewport; not equivalent to real-device Web verification |
| CCD-06    | dialog unit + App preview                                          | field/button order, missing-capability disable, solo flight, failure retry, copy local feedback, mock action log  |
| CCD-07    | Hero unit + App iframe origin check                                | contentWindow/instanceId/channel, unknown-event rejection; no same-origin, parent DOM unreadable                   |
| CCD-08    | cache/service integration                                          | concurrent acquire on the same service, multiple leases, cache clear protects active bundles, host cancels downloads; different hosts use independent roots, no multi-process shared cache claimed |
| CCD-09    | existing start-plan-manual-claim-experience E2E + banner unit      | success/pending/failure, continuous polling, copy share, model settings/connect navigation; failure state builds no Hero |
| CCD-10    | shared types, component fallback, Web build, 390px viewport        | Desktop resources belong to the local host and never land in the workspace; Web/phone have no Desktop loopback entry; real-phone and remote-workspace run verification not done |
| CCD-11    | spec explicit limits                                               | markdown only compatible with the original text; formal dismissal/frequency control belong to later rollout, not counted as covered |

## Run evidence

- Outline removal: 10 component unit tests and targeted macOS App MTC-01/07/08 passed (`desktop-e2e-20260911-110642-086`); border is 0px in both light and dark themes, and translucent-background/hover regressions passed. Architecture and lint passed; typecheck still has pre-existing model-migration errors; no new cross-platform real-device verification.

- 2026-09-11 media close button: 10 component unit tests and targeted macOS App MTC-01/07/08 passed (`desktop-e2e-20260911-110305-161`); verified white icon/light outline under light and dark classes, default black 50% / hover 65% / restore on leave, and cancel reporting. architecture-governance scopes the shared UI styling; pending regressions are kept per e2e-case-lifecycle. Lint 0 errors / 49 pre-existing warnings; full and E2E typechecks remain blocked by pre-existing model-interface migration errors. An accidental full marketing-suite run still has other failing cases and is not evidence this change fully passes; Windows/Linux/phone real-device not verified.

- 2026-09-11 borderless/top clipping: new unit tests failed first, then the fix; 12 unit tests across 2 files passed. 12 macOS isolated Marketing Touch App E2E passed, run `desktop-e2e-20260911065419725-p49538-44fd937cd2b33621`, covering real iframe top corners not hit-testable, corner radius matching the shell, zero border, and the original interaction regression. Screenshots confirm the top clipping. typecheck, E2E typecheck, and architecture checks passed; lint 0 errors / 46 pre-existing warnings. This round did not add Windows/Linux/phone real-device or full two-theme visual acceptance, and does not change the original compatibility boundary.

- Full App preview: 4/4 passed, `packages/desktop/.e2e-artifacts/desktop-e2e-20260904040413280-p12214-57effa9488fe0d38/summary.md`, including narrow-screen/reduced-motion and focus assertions that closing content returns to the load button and closing the panel returns to the entry.
- Weekend final regression: 4/4 passed, `packages/desktop/.e2e-artifacts/desktop-e2e-20260904040659110-p17722-92d58f3c5b964911/summary.md`.
- Web build, root typecheck, and E2E typecheck passed; lint 0 errors, 40 pre-existing warnings.
- Final focused tests: 80/80 across 10 files passed (including two focus regressions); Node HTTP mock 2/2 passed.

## Issues found during runs

1. The new ZIP dependency got inlined into the ESM main/host, and Electron reported `Dynamic require of "fs" is not supported` at entry. yauzl was externalized, listed as a Desktop runtime dependency, and added to the artifact dependency check; the real App started successfully and completed the ZIP cases, with a tsup regression test added.
2. Two Weekend regressions showed an extra "「模型设置→返回工作区」" (model settings, back to workspace) click while waiting on polling; logs prove the result closed via close, not because the owner was unmounted. A round without that extra action passed 4/4; test input-event diagnostics were kept, and the polling state machine was not changed on this basis.
3. `safeParse`'s refine on `https://` once threw directly; it now checks URL.canParse first, with an invalid-URL test added.
4. The narrow-screen test once sampled 421px mid width transition (target viewport 390px); after adding a layout-convergence wait, the original boundary assertions were kept with no production CSS relaxation.
5. A controlled dialog has no Radix Trigger, so focus falls to body after close. After unit-test reproduction, open-source recording/restore was added and the preview panel uses DialogTrigger; temporarily disabling the button during async loading loses activeElement, so the preview explicitly passes the host-side returnFocusRef (not a cloud field). The real App's load-button/entry focus assertions passed.
6. One Weekend wrap-up rerun timed out expanding the Subagents model submenu after the claim dialog closed and settings navigation/entitlement refresh finished; only failure-scene diagnostics were added, with no model-business change or assertion relaxation. A rerun of the same production code passed 4/4. That interaction jitter has no proven root cause; it stays as an E2E stability risk and is not claimed fixed.

## Limits and manual acceptance

- New preview cases stay at `ui-shell/manual-review/pending` and were not self-promoted.
- Currently verified on macOS Electron; Windows/Linux/real phones not tested. Cross-platform path constraints are covered by service unit tests and are not passed off as platform run results.
- Web/phone cloud ZIP hosting and production CDN trust/signing/delivery are not integrated. The Desktop cache only guarantees reuse within the same host lifetime.
- mock scenario actions never call the real business; the real claim boundary is verified by the existing Weekend E2E and does not request the live campaign.
