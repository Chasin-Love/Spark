# User Feedback and Ticket Upload Privacy Optimization Implementation Plan

> 2026-09-29 default-value update: per the user's request, new feedback logs default to checked and can be manually unchecked; FB-PRIV-01/08 now verify default-on and cancellable, FB-PRIV-02 keeps the submit-time selection and background-resume assertions. This document's default values and acceptance matrix are in sync; the current default behavior follows `docs/feedback-simplified-flow.md`, and the log collection and sanitization boundaries are unchanged.

> Status: implementation and client-side verification complete, not yet released. Branch `codex/sensitive-upload-privacy`, baseline `efcec33905`.

**Goal:** tickets carry only the user-confirmed description/contact/images and necessary device info; optional logs default on and can be unchecked, with the collection scope explicitly limited, and all feedback archive paths uniformly sanitized.
**Architecture:** shared provides an I/O-free feedback-text sanitization policy; services' feedback domain is the sole owner of diagnostic archive collection, filtering, sanitization, ZIP and cleanup; desktop injects extra diagnostic log sources; the UI only renders drafts and submit choices. The existing ticket/attachment protocol and background job owner are kept.
**Tech:** TypeScript, Node fs/promises, yazl, React, Vitest, Electron E2E.

## Scope and Decisions

The user explicitly said "don't touch the rest for now, only look at the user feedback/ticket upload part": repo snapshots, automatic telemetry, model requests and the remote-control protocol are all unmodified. Code-change layers include draft-default, validation, commit-effect, presentation. Privacy engineering work cannot replace server-side retention periods, access authorization, deletion mechanisms and legal review.

- New feedback logs default on and can be unchecked; all help, task, error and remote-connection entries behave consistently, and an explicit uncheck or a restored draft's false must not be overridden. Resuming the same background job keeps the user's submit-time choice.
- No automatic screenshot when opening feedback. File picking, paste, drag-drop, preview and delete are kept; image content is checked by the user, and the copy says so explicitly.
- Upload archives only accept the day's text logs from app `logs/`, desktop CLI `log/` and CUA `*.exit.log`; databases, config, rollout, session bodies, binaries and symlinks are excluded. The fallback implementation follows the same policy and omits missing sources.
- At most 8 MiB per file, 32 MiB total input for the full package, 2 MiB for compact; over-limit plain logs keep a bounded tail of recognizable complete records before sanitization; config and memory records still require complete parsing. Traversal depth/count is bounded; the latest boundary is in [feedback diagnostic log upload boundary](../feedback-log-export-alignment.md).
- Structured logs recursively delete keys, body/message/tool input-output fields; text detection covers common credentials, private keys, URL credentials and user directories; unsupported encodings, binaries and unreadable files are all skipped, never copying raw files as a fallback.
- Auto troubleshooting templates are sanitized first; the hidden appended model-config list is removed. User body and contact fields keep the user's intent; before sending, the server side adds one more pass of common-credential cleaning on title/description, without changing user-provided contact info.
- The local manual "export logs" keeps its original contract; it is no longer the full source for feedback upload.

## Impact Brief

| UI entry                                          | Draft owner / default                                            | Submit / authoritative owner                                 | Mode and invariants                                     |
| ----------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------- |
| help menu, task menu, chat/subscription errors, remote connection failure | feedbackStore → FeedbackSubmitForm; logs true (cancellable), images empty | feedbackSubmissionJob → feedbackService → FeedbackHttpClient | desktop uses local services; mobile unsupported keeps the existing boundary |
| new feedback / feature suggestion                 | separate drafts: new feedback defaults logs on, standalone feature suggestions attach no logs | same as above                              | user can edit the description and check attachments     |
| background job resume                             | job.formDraft submit-time snapshot                              | job registry, located by jobId                               | does not affect other jobs, does not re-capture screenshots |
| supplementary ticket                              | user-picked attachments and text                                | feedbackService                                              | no new automatic collection                             |
| local export logs                                 | explicit user export                                            | desktop exportLogs                                           | not affected by the feedback source whitelist           |

Must-check relationships: UI default/auto screenshot → job.includeLogs → prepareCompactLogArchive → desktop injection / services fallback → ZIP → uploadFile; auto context → create/comment HTTP. State owners keep the existing layering, no new queue. The login token/deviceMid are used for existing identity auth and are not written into log archives.

The codegraph tool is currently unavailable; the two-layer call relationships above (depth 2) were cross-verified with precise source call sites and rg, without treating every statically reachable item as business impact. The feature graph lacks a dedicated node for feedback upload, recorded as a graph-drift-candidate; `.agents` is currently read-only - registering this upload boundary later is suggested, and graph maintenance does not block the fix.

## Implementation Steps

1. **Spec and cases (this file and the existing feedback spec)**: update default values / archive scope / screenshots / auto context; list allowed and forbidden data, compatibility boundaries and cases. Only then change code.
2. **Regression first**: add feedback-text sanitization cases in shared; services `compactLogArchive.test.ts` gains nested JSON, database/rollout, binary/symlink, expired/oversized file and ZIP byte-content checks; desktop `exportLogs.test.ts` updates feedback assertions and keeps manual-export assertions; the UI covers default-on, submit-after-uncheck for each entry, and background resume. Run them first and record the expected failures.
3. **Unified feedback archive**: add services `feedbackLogArchive.ts` and shared `feedbackPrivacy.ts`; compact/full fallback and desktop feedback injection call the same builder; bounded async file reads, sanitize then write the ZIP, clean up on exceptions. The original manual export stays independent.
4. **Form and tickets**: unify the feedback entries to default-on, cancellable, no auto screenshot; update the Chinese/English privacy hints; remove the hidden model list, sanitize auto templates and server-side text outlets, and strip path parts from attachment filenames.
5. **Integration verification and re-review**: check all decompressed content with synthetic sensitive markers; ticket requests use mocks, no real feedback is submitted. Run affected Vitest, typecheck, lint, architecture:check --changed; desktop/mobile shared form interactions are verified per E2E capability. Environment blocks are recorded explicitly, not claimed covered.
6. **Delivery**: check the diff and references, confirm no snapshot/telemetry changes; a local Conventional Commit only after all necessary verification passes; no push, no MR.

## Acceptance Matrix and E2E Handoff

| Case ID    | State/action                                    | Assertion                                                                     | Evidence                    |
| ---------- | ----------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------- |
| FB-PRIV-01 | new feedback, each automatic entry              | logs default on and cancellable, no automatic capture call                    | UI tests + E2E              |
| FB-PRIV-02 | default submit / submit after uncheck / resume background job | only this time's selected attachments upload, resume keeps the original choice | job/UI tests + service mock E2E |
| FB-PRIV-03 | full/compact/desktop archives                   | SQLite, config, rollout, symlink, binary, expired/oversized files absent      | temp directory + ZIP decompression |
| FB-PRIV-04 | nested JSON/escaped strings/multi-line private keys/Authorization/URL | synthetic secrets appear in no ZIP entry                      | shared + ZIP regression     |
| FB-PRIV-05 | diagnostics containing prompt/messages/tool data | bodies removed, event types/error codes/counts usable                         | text sanitization tests     |
| FB-PRIV-06 | ticket creation and supplement                  | common credentials cleaned in title/description; user contact and explicit body intent kept; no model list | service/UI mock HTTP        |
| FB-PRIV-07 | local export/cancel/failure                     | manual export compatible; archive failure cleaned up; create cancel triggers no attachment | existing regression         |
| FB-PRIV-08 | desktop/phone, Chinese/English                  | toggle meaning and hints consistent, narrow screens accessible; phone unsupported unchanged | shared UI + E2E             |

Main dimensions: source desktop/fallback, logs default-on/off/restored, file text/binary/symlink/expired/over-limit, authorized new/background resume, language/viewport. Pruning: repo snapshot and telemetry excluded per the user's instruction; no full Cartesian product over model providers, since the upload privacy policy is provider-independent; automatic pixel recognition of screenshots is out of scope, constrained through proactive selection and preview hints. E2E uses a local mock service and temp log directories, touching no real accounts/tickets; new cases stay manual-review/pending only, no automatic promotion.

FB-PRIV-02 addition: mount the real `FeedbackSubmitForm`, submit helper and background job in an isolated Chromium window, replacing only `IFeedbackService` with an in-memory mock. A default submit must call archiving and log upload; a submit after unchecking must make zero archive/upload calls; after a real job creation failure, unmount and resume by jobId, and the second submit keeps the original true/false. Zero calls are confirmed by the job's terminal state, not just a short timeout. This case verifies the Renderer-to-service boundary and does not claim real HTTP/OSS or phone remote-control coverage.

2026-10-19 formal migration re-check: the real form's two cases passed their first-round assertions, and FB-PRIV-02's packaging precondition failed because the repo root path followed the pending directory's depth.
Fix the root path per the formal directory, first verify esbuild can resolve the real form entry, then replay the whole case; form and service behavior unchanged.

## Pending External Confirmation

Server-side ticket/OSS retention, deletion, access audit and cross-region storage are outside what this client repo can verify. The client implements the confirmed default-on, cancellable behavior; it does not replace server-side or privacy-approval conclusions.

### E2E Case Placement

`packages/desktop/test/e2e/feedback/upload/feedback-upload-privacy.test.ts` verifies FB-PRIV-01/02/08: FB-PRIV-01/08 open the form through the real help menu, checking logs default on, user-cancellable, no automatic images, and repeat under narrow/wide windows and Chinese/English; FB-PRIV-02 uses the real form/helper/job with an in-memory `IFeedbackService` mock in isolated Chromium, verifying default submit, unchecked submit and the log choice and service calls on jobId-resumed retry, not covering real HTTP/OSS. It reuses help client/config local fixtures; no real tickets or model requests are created. The phone remote-control service stays unsupported; narrow viewports serve only as shared-UI responsive evidence, not remote-control end-to-end upload coverage.

## First Implementation's Verification Record (2026-09-18)

- Completed the unified archive, feedback text sanitization, entry authorization defaults, screenshot behavior, model-list minimization and attachment temp-path isolation; repo snapshot and automatic telemetry untouched.
- Regressions recorded expected failures first, then the implementation was completed. Synthetic data covers JSON/JSONL, UTF-16, nested keys, bodies, the file whitelist, capacity and symlink boundaries; requests were checked with mocks, no real user data uploaded.
- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` pass; lint has 55 pre-existing warnings, no errors. `git diff --check` passes.
- Affected unit tests: 25 files, 140 cases, all pass; the 2 desktop feedback E2E cases pass, covering 1280px English, 430px Chinese and their light/dark themes; screenshots were checked. The new E2E stays manual-review/pending, not promoted.
- Local dependencies and the lockfile were once inconsistent; reinstalling per the frozen lockfile fixed the build; dependency declarations and the lockfile were not modified. Phone remote-control ticket upload stays the original unsupported; real phone upload verification is not claimed.
- Server-side permissions, retention and deletion are not yet verified; automatic sanitization still cannot recognize arbitrary business secrets, and users must check images they proactively select themselves.
