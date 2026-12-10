# Auto-screenshot design for issue reporting

## Background

The "问题上报" (Report Issue) item in the top Help menu currently only opens the generic "提交反馈" (Submit Feedback) dialog and does not automatically carry the task scene the user was seeing. Task right-click feedback, task feedback in the Header more menu, and remote-connection-failure feedback already capture the current Electron window via `IPlatformService.captureWindowScreenshot()` and pass the result to the feedback form as `FeedbackSubmitDraft.screenshots`.

This requirement: after the user clicks "问题上报" (Report Issue) in the Help menu, the current window's task screenshot is automatically placed into the screenshot area of the "提交反馈" (Submit Feedback) dialog.

## Goals

- When the Help menu's "问题上报" (Report Issue) is clicked, capture the current window's current view first, then open the "提交反馈" (Submit Feedback) dialog.
- The screenshot should appear in the feedback form's existing "截图" (Screenshots) area, with count and deletion reusing the existing `FeedbackScreenshotPicker`.
- The screenshot target is the current window's task scene, not including the feedback dialog about to open.
- Desktop uses the existing Electron platform screenshot capability; on Web, mobile Web, or screenshot failure, the feedback dialog opens normally without a screenshot.
- Do not change the behavior of menu items like "给产品提需求" (Request a Feature), "用户社群" (User Community), "产品文档" (Product Docs), or "导出日志" (Export Logs).

## Non-goals

- No screenshot editing, cropping, or annotation capability.
- Do not change the feedback submission upload protocol, ticket fields, or log upload logic.
- Do not modify remote-control relay, main process, session/task stream, snapshot, queue, or replayable recovery semantics.
- Do not push the screenshot capability down into the service layer or remote-control business state.

## Existing implementation basis

- `packages/shared/src/platform.ts` already defines `captureWindowScreenshot?(): Promise<WindowScreenshotResult | null>`, with a comment stating the Web fallback may return `null`.
- `packages/desktop/src/main/desktopMainIpcPlatform.ts` already captures the current window via `BrowserWindow.fromWebContents(event.sender).webContents.capturePage()`.
- `packages/desktop/src/preload/index.ts` and `packages/desktop/src/renderer/src/main.tsx` already expose `captureWindowScreenshot` to the UI platform service.
- `packages/ui/src/WorkspaceHelpMenuButton.tsx` is the component holding the Help menu entry in the screenshot; today `handleOpenIssueReport` only calls `openFeedbackSubmit(...)`.
- `packages/ui/src/feedback/FeedbackSubmitForm.tsx` already supports initializing the screenshot area from `initialDraft.screenshots`.

## Design

### Entry behavior

The "问题上报" (Report Issue) menu item of `WorkspaceHelpMenuButton` becomes async:

1. The user clicks the menu item.
2. The UI calls the safe screenshot helper.
3. The helper calls `platform.captureWindowScreenshot?.()`.
4. The helper converts a successful result to `FeedbackAttachmentDraft[]`; when the capability is missing, the result is `null`, or it throws, it returns an empty array.
5. The UI calls `openFeedbackSubmit({ type: "bug", module: "其它", severity: "P2-中", includeLogs: true, screenshots })`.

The screenshot call happens before `openFeedbackSubmit`, so Electron captures the current task window, not including the feedback dialog itself.

### Helper boundary

Add a small UI helper, for example `packages/ui/src/feedback/feedbackScreenshotDraft.ts`:

```ts
import type { IPlatformService } from "@spark/shared";
import type { FeedbackAttachmentDraft } from "@/feedback/feedbackStore.js";

export async function captureFeedbackScreenshotDraft(
  platform: Pick<IPlatformService, "captureWindowScreenshot">,
): Promise<FeedbackAttachmentDraft[]> {
  const screenshot = await platform.captureWindowScreenshot?.().catch(() => null);
  return screenshot ? [screenshot] : [];
}
```

This helper only handles UI draft assembly: no logging, no toast, no retry. A screenshot failure is usually not the main-flow error of a user submitting feedback, so silent degradation keeps the feedback dialog opening.

### Compatibility

- Desktop: reuses the existing IPC screenshot capability.
- Web: `captureWindowScreenshot` may not exist or may return `null`; the feedback dialog still opens.
- Mobile remote control: adds no independent runtime, host, or remote-control state; it only reads the platform's optional capability at the current UI entry, keeping the replayable/continuous link boundary unchanged.
- Theming and i18n: no new visible copy, no style changes; the feedback dialog keeps using existing components and i18n strings.

## Tests

- Add unit tests for `captureFeedbackScreenshotDraft`:
  - On screenshot success, returns an array containing one `FeedbackAttachmentDraft`.
  - Returns an empty array when `captureWindowScreenshot` returns `null`.
  - Returns an empty array when `captureWindowScreenshot` throws.
- Add or update component tests for `WorkspaceHelpMenuButton`:
  - After clicking "问题上报" (Report Issue), waits for the screenshot Promise first, then calls the feedback store's `openSubmit`, with the screenshot in the draft.
  - On screenshot failure, still calls `openSubmit`, with `screenshots` an empty array in the draft.
- Full mechanical checks:
  - `pnpm typecheck`
  - `pnpm lint`

## Risks and regression points

- If the screenshot Promise slows down, the feedback dialog opens later. The current screenshot is a local window capture and is expected to be fast; if optimization is needed later, it could open the dialog first and show a screenshot loading state, but that would widen the feedback form's affected surface.
- If the Electron screenshot fails, the user can still submit text and logs; the degraded behavior is acceptable.
- This change does not touch the feedback upload link, so it does not change the screenshot upload file format, size limit, or the 6-image cap.
