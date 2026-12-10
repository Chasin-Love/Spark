# Right-Side Image Preview Actions

## Download and Add to Chat (2026-10-14)

User confirmed: 「添加到聊天」 (Add to Chat) follows the file tree's file-reference approach, adding to the current input box without auto-sending. This round covers empty drafts, existing drafts and workspace isolation; state combinations of send, queue, fork and rewind are outside this expansion.

- The image area's right-click menu offers 「添加到聊天」 (Add to Chat), 「复制图片」 (Copy Image), 「下载图片」 (Download Image). On narrow screens an 「图片操作」 (Image Actions) button expands the same menu, avoiding reliance on right-click and horizontally stacked buttons.
- Download reuses the full-screen image preview's bounded download and `IPlatformService.saveFile`; desktop uses Save As, cancel shows no error, and Web uses a browser download. It saves the original bytes and image format (PNG/JPEG/WebP/SVG etc.), does not download SVG as a screenshot, and does not change the existing semantics of copying PNG.
- A successful native save only shows 「下载成功」 (Download complete) with no file path; the full-screen image preview uses the same short prompt. While the browser has not yet confirmed writing to disk it still shows 「图片下载已开始」 (Image download started); cancelling the save shows no prompt.
- Add to chat reuses `dispatchWorkspaceFileAddToChat`: the currently focused Composer appends the file mention and focuses; existing text and attachments are kept, and no user message, upload or Agent request is produced.
- After a successful add, when the menu (right-click menu and the narrow-screen 「图片操作」 (Image Actions) menu) closes, focus is not returned to the image preview area and stays in the Composer; on copy, download and add failures, focus still returns to the preview area per default menu behavior.
- A file reference must have a real source path and workspacePath. A relative reference is generated only when the image path is indeed inside the source workspace; an image outside the workspace keeps an absolute path even if it has the same name as a file inside the workspace. A local file in a draft that is unbound or bound to a different local workspace uses an absolute reference. When a remote Host is involved, `workspaceIdentity?.trim() || workspacePath` must match; with a different remote identity or no source path the reference entry is disabled, and a remote path is never inserted as a local path.
- Download extensions cover PNG/JPEG/APNG/AVIF/BMP/GIF/ICO/SVG/WebP supported by the preview. When MIME is unknown, the image extension of a trusted source filename is kept; a known MIME takes priority so the extension matches the format.
- For an SVG with a source path, the download reads the original bytes in a bounded way at click time through the file service of the matched source workspace, and does not use a data URL re-encoded by the text preview. Only an inline SVG with no source file is downloaded from the current inline content.
- PreviewPane reads content along the existing source scope, and a reference only changes the current Composer's renderer draft; `remoteSessionId`, shared-host attachment and continuous/replayable restore semantics are unchanged.
- When the image has not loaded or the current image action has not finished, copy/download are disabled; when there is no Composer able to receive it, adding a reference explicitly reports failure.

```text
File SVG path → original bytes read by the source workspace's fileService ─┐
Other images/inline SVG original bytes ──────────────────────────────┴→ shared bounded download → Desktop saveFile / Web download
current image path + workspaceKey → match focused Composer → original file-reference event
                                                   └─ append to draft, do not send
```

New acceptance: PIA01 original-format download and cancel; PIA02 file reference and attachment retention for empty/existing drafts; PIA03 same path with different workspace identity refuses cross-use; PIA04 mobile width, Chinese/English, dual-theme menu reachability. The desktop candidate and file fixtures stay in `conversation-session/manual-review/pending`; real mobile devices, real SSH/WSL/Docker and Windows/Linux native Save As, if not run, must be clearly labeled.

Review regression: PIA01 adds extension and original-byte comparison for APNG/BMP/ICO, and a non-UTF-8 SVG with an ISO-8859-1 declaration; PIA03 adds same-name images inside and outside the workspace, checking that after the file-reference event is consumed the canonical mention keeps the external image's absolute path. The existing desktop PIA02 keeps checking draft retention and zero sends in the actual Composer. It follows the confirmed draft/download semantics and adds no send or session state combinations.

## Behavior

- Ordinary images and SVG render results in the right preview offer a 「复制图片」 (Copy Image) right-click menu.
- On desktop the focusable preview area uses a keyboard menu; narrow screens show a text-labeled 「图片操作」 (Image Actions) menu button, avoiding reliance on the mouse right-click.
- Copy writes to the current client's system clipboard in PNG format, keeping the image's natural size and transparency; SVG, JPEG and the like are rasterized first, and what is copied is the image rather than a path, source code or a screenshot with a checkerboard background.
- The entry is disabled before the image finishes loading and while copying is in progress. On completion a success prompt is shown; on decode, clipboard permission or API unavailability, failure is explicitly reported, never falsely reporting success.
- Reuses existing menus, buttons, toast, theme tokens and Chinese/English translations; the preview layout, Retina display rules and SVG source toggle are unchanged.

## Boundaries and Timing

```text
current preview image → user right-click/button → immediately submit ClipboardItem(Promise<PNG>)
                                  └─ current img natural pixels → canvas → PNG
system clipboard write done → success prompt; any step rejected → failure prompt
```

PNG conversion must create and submit the promise immediately within the user action, so an async conversion does not first consume Safari's user-activation permission. The component only owns this copy's pending state, adding no service-layer or main-process business state.

Remote files follow the existing file read and preview data chain, and the copy happens on the client viewing the image; no Agent request is introduced, and the recovery boundaries of workspaceIdentity, desktop continuous or web remote replayable are not modified. It does not extend to a full-screen session image gallery.

## Verification Cases

| ID     | Precondition and action      | Assertion                              |
| ------ | ---------------------------- | -------------------------------------- |
| PIC-01 | Right-click copy after a PNG loads | The native clipboard holds an image, with pixel size matching the original |
| PIC-02 | Right-click copy after SVG preview | The native clipboard holds a PNG, pasteable as an image after copy |
| PIC-03 | Open image actions on a narrow screen and choose copy | Same as the right-click path, no horizontal overflow |
| PIC-04 | Loading, decode failure or clipboard rejection | Entry disabled or explicit failure, no success shown |
| PIC-05 | Light/dark theme, Chinese/English, keyboard menu | Text visible, menu operable, preview layout unchanged |

E2E candidate: `packages/desktop/test/e2e/ui-shell/panels/preview-pane-image-copy.test.ts`. This case only goes through the file tree and image preview and does not change session state; it stays pending before manual review.

## Verification Record (2026-10-14)

### Review Fix Verification

- The first review's CR-01/02/03 are fixed: external images keep absolute references, preview-supported formats keep the correct extension, and file SVG downloads original bytes through the source file service.
- The new regressions first reproduced failures: out-of-workspace path and format-extension unit tests failed; the real desktop APNG default save name was wrong. After the fix 135 affected unit test files, 2303 items pass.
- The expanded macOS Electron candidate passes 2/2 (`desktop-e2e-20261014073357957-p93626-1fd083e49fa01cc4`): saved bytes and default filenames of PNG/APNG/BMP/ICO and UTF-8/ISO-8859-1 SVG, cancel, draft/attachment retention and zero sends.
- Browser 9/9 pass: the original 8 groups of desktop/mobile width, light/dark theme and Chinese/English interaction, plus the absolute-reference event chain for same-name images outside the workspace.
- Root typecheck, desktop typecheck:e2e, lint, architecture and the candidate fixture check pass; lint still has 210 pre-existing warnings. Platform verification limits are the same as the next section.

### Success Prompt Simplification Verification

- After native Save As completes only 「下载成功」 / 「Download complete」 is shown, with no path in the prompt. A standalone Electron window actually downloaded and the short prompt and file bytes were checked.
- Final regression: 501 affected unit test files, 5417 items pass; desktop candidate 2/2 (`desktop-e2e-20261014080901855-p14519-20731221317b237a`), browser 9/9 pass; typecheck, lint, architecture pass.

### Download and File Reference Follow-Up Verification

- macOS desktop: `conversation-session-preview-image-actions` final 2/2 pass, run `desktop-e2e-20261014070220038-p64953-d881563a059ec2b4`. Verifies PNG/SVG original-byte saving, cancel, empty/non-empty drafts, focus, original attachment retention and zero model requests.
- Browser: `node --test packages/ui/test/browser/manual-review/pending/preview-image-actions.test.mjs`, 390/1100px × Light/Dark × Chinese/English, 8/8 pass in total; each group actually performed copy, download and add-reference.
- Workspace references and component events, and original-format download, are verified by focused units; the E2E startup fixture's 41 regressions pass. The candidate still awaits manual promotion, and Docker admission is not claimed.
- Final affected regression 504 files, 5447 items pass; root typecheck, desktop typecheck:e2e, lint, architecture checks and candidate fixture validation pass. The feature map already has 4 dangling edges, this change adds 0, and the new code seeds validation passes.
- The follow-up feature did not verify Windows/Linux native Save As, a real mobile Safari device or a real remote Host.

### First-Version Copy Verification

- macOS Electron: open SVG/PNG from the real workspace file tree, right-click copy and read the native clipboard size, and verify the keyboard Shift+F10 menu; 1 E2E case passes.
- Chrome: at the 390×844 touch viewport, button copy under light/dark themes and Chinese/English passes; a 720×440 SVG outputs a same-size PNG; a Retina PNG output keeps the 64×48 original pixels and transparent areas; on clipboard rejection only a failure prompt appears.
- `pnpm test:unit:affected --base <change baseline>`: 499 files, 5387 items pass; includes this feature's 7 unit tests.
- `pnpm typecheck`, desktop `typecheck:e2e`, `pnpm lint`, `pnpm architecture:check --changed` all pass. lint has the repo's pre-existing warnings.
- Windows and Linux native clipboards and a real mobile Safari device were not run; touch verification used a browser-simulated viewport and does not represent real-device or remote host full-chain acceptance.

The candidate E2E starts the environment with the public replay fixture and produces no model requests:

```sh
SPARK_E2E_MANUAL_REVIEW=1 \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json \
pnpm --filter @spark/desktop test:e2e -- \
  --spec './test/e2e/ui-shell/panels/preview-pane-image-copy.test.ts'
```
