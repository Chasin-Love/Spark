# Oversized image upload hint exposes an internal error code

Status: needs-triage

2026-10-17: confirmed by promotion replay. Only records the product defect; no product implementation changed.

- Case: T04 of `packages/desktop/test/e2e/conversation-session/attachments/manual-review/pending/conversation-session-oversized-inline-image-attachment.test.ts`.
- Repro: paste a 21 MiB PNG File with no local path into the draft.
- Actual: the attachment enters `failed`; the card's accessible hint and retry button title both read "上传失败：oversized-inline-image-attachment" ("Upload failed: oversized-inline-image-attachment"), with nothing about the image being too large, the size limit or the file name.
- Expected: T04 requires showing an image-too-large error before sending, keeping the body and attachment, creating no user message and sending no model request.
- Root cause: `chatAttachmentErrors.ts` builds `OversizedInlineImageAttachmentError` with an internal error code; the upload-failure branch of `v4/composer/useComposerAttachments.ts` puts the error message straight into `uploadError` without converting it to a localized attachment-size hint.
- Runtime evidence: `E2E_OVERSIZED_ATTACHMENT_STATE` from `pending-promotion-repair-upload-final-1-1-20261016-02001f1247` preserves the real DOM, failure state and hint text. T05 in the same file passed: sending a real large image by local path does not inline base64.
- Spec: [attachment boundary T04/T05](../../conversation-session-case-catalog.md). Keep the original error-semantics assertions; an internal error code is not acceptable as a user-facing hint.

Acceptance: the same paste shows an understandable image-too-large hint; send stays disabled, body and attachment are kept, and the Provider request count does not grow.

## 2026-10-20 follow-up run evidence (staging 52cd1bc1d3)

T04 of `pending-resume-52cd-extra-a-913-pending-20261019` failed again; `E2E_OVERSIZED_ATTACHMENT_STATE` shows the attachment as failed, and the alert and retry button still show "上传失败：oversized-inline-image-attachment" ("Upload failed: oversized-inline-image-attachment"). T05 local-path sending passed.
