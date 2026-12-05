# Feedback attachments upload in background with window dismissed

## Background

Feedback submission first creates a ticket, then uploads screenshots and diagnostic logs. Exporting and uploading diagnostic logs can take a long time; if the submission window stayed open the whole time, the user would be blocked in the dialog for long.

## Behavior

- After the user clicks "提交反馈" (submit feedback), the feedback window stays open during ticket creation.
- The ticket creation request must set a finite timeout, so a hung feedback service or network link never leaves the submit button permanently at "正在连接反馈服务" (connecting to the feedback service).
- Cancel during ticket creation must be a real cancel: the UI tells the host process to abort the current creation request via the feedback service's creation operation id, and stops the later screenshot and log upload.
- After the ticket is created, screenshot and log attachments go to background upload, and the feedback window closes automatically.
- The top help menu's "问题上报" (report an issue) and other new-feedback entries always open a fresh submission form, never auto-binding any existing background submission task; the user need not wait for the previous feedback's attachments to finish uploading.
- Background submission tasks exist independently by `jobId`. When several tasks are unfinished, the window's bottom right shows one status card per task, not just the last task.
- Clicking an unfinished task's card binds the feedback dialog only to that card's `jobId`, showing its progress and restoring that submission's original problem description, contact info, screenshots, log toggle and ticket category; closing it leaves the task running in background. The new-feedback entry and "open a specific background task" are two different actions.
- A background task saves a snapshot of the user's form at submission time. The problem description must use the user's typed original text, never reverse-reconstructed from the backend `ticketInput.description` that already has model, type and other diagnostics spliced in.
- If the user added no screenshot and turned log upload off, there is no background attachment phase, and the original post-submit navigation behavior stays.
- Closing the window does not cancel the background upload task after ticket creation; the existing background upload status UI keeps showing progress, pause and errors; if the close happens before ticket creation succeeds, the creation request should be cancelled.
- If ticket creation fails, the window does not auto-close, the existing error state keeps showing, and the user may edit and retry.
- If an attachment upload fails, the submission window does not pop back up; the existing background job error and notice logic applies.
- If the user actively cancels ticket creation, the submission state resets showing "反馈提交已取消" (feedback submission cancelled), and no attachment upload task is created; even if the backend later returns creation success, the old submission job is not revived.

## State and interaction boundaries

```text
new feedback entry
    |
    v
[fresh submission form, submissionJobId = null]
    |
    | ticket created, attachments keep uploading
    v
[background task job-A + form snapshot A] ----\
                                  +--> bottom-right card list --> click A --> [progress dialog + form snapshot A]
[background task job-B + form snapshot B] ----/                    \-> click B --> [progress dialog + form snapshot B]

clicking "问题上报" again ---------------> [fresh submission form, submissionJobId = null]
```

- `openSubmit(draft)` only means "new feedback" and must clear `submissionJobId`.
- `openSubmissionJob(jobId)` only means "view a specific background submission", never degrading to "take the last active task".
- `FeedbackSubmissionJob.formDraft` is each task's independent read-only submission-time snapshot; the dialog restores this snapshot by `jobId`, never reading other tasks' or the current new form's state.
- The background card list subscribes to the global job registry; tasks never share form `submitting`, progress or cancel state between them.
- This feature is an app-level local feedback capability, introducing no workspace state and changing no desktop `continuous` or phone remote-control `replayable` message path.

## Non-goals

- The feedback backend HTTP protocol, attachment upload protocol, screenshot selection and log packaging rules are not modified.
- The "我的反馈" (my feedback) list and ticket detail behavior are unchanged.
