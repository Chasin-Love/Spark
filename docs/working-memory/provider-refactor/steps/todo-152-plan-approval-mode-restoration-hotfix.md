# Todo152: restore permissions after plan approval and sync the composer (hotfix)

Status: superseded by Todo151, no longer executed separately. On 2026-09-15 the user switched to splitting permissions and Plan directly; the original post-approval UI residue problem merged into [Todo151](./todo-151-independent-plan-state-draft.md). The 2026-09-14 historical plan below is kept but does not represent the current ruling; in particular, the `prePlanMode` restore chain is no longer built per this entry.

## Required fixes

1. After ExitPlanMode is truly approved and exits successfully, the composer no longer retains this Plan and shows the permissions restored by the execution side; the next ordinary message must not re-enter Plan over a stale draft.
2. Restore the permissions from before entering Plan: an existing session keeps the explicit permissions from before that session entered; a new session keeps the permissions decided before an ordinary new task entered Plan, including an explicit user choice. It must neither fall to `build` regardless of source nor be uniformly raised to `yolo`.
3. Both ends restore the same target permission; the UI may not show restored while the Runtime still executes in another mode. Approval continues the current Turn without adding a user Submission; rejection/feedback does not exit Plan.

```text
permissions before an existing session entered / permissions initialized or explicitly chosen for a new task
                       ↓ save this return target
                    submit the Plan
                       ↓ approved successfully and exited
          Runtime restores the target → Composer exits this Plan in sync
```

## Verified code facts and implementation constraints

- `core/src/runtime/session-mode-port.ts` uses the in-memory `prePlanMode`, falling back to `build` when missing; `methods/config.ts` already remembers the previous value on ordinary mode switches, but with Plan as the initial config or a cold restore, that previous value may not exist.
- `ui/src/v4/composer/useDraftConfigControl.ts` initializes the draft from the Session only once and never follows the exit afterward, so the execution side has exited while the draft still says Plan.
- `newTaskDraft.ts` takes `recent.mode ?? build` for an ordinary new task; `composerRecent.ts` also writes Plan into recent after a Submission is admitted. So the return target must be kept before entering/submitting Plan: it cannot read the Plan-overwritten recent at approval time, nor treat a new Runtime's default build as the user's original intent.
- Do not judge "existing session" by "has a sessionId": pre-creation before the first submission does not equal a clear permission history.
- Prefer reusing the existing return-target mechanism; the minimal information needing entry plumbing or persistence is refined during implementation. When an old record truly has no permission facts, conservatively keep build rather than guessing full access.
- Only sync this real exit; do not clear the body, model or attachments, do not keep overwriting the user's draft with general snapshot updates, and do not overwrite new permissions / a new Plan the user explicitly chose afterward. Duplicate or replayed events must not consume the exit effect again.
- Do not split mode, change the system prompt, or adjust the Plan/Goal mutual exclusion or tool permission rules; both desktop-local and phone shared-host use the authoritative exit result, with no new queue or cross-end broadcast of permission defaults.

## Acceptance

- An existing session enters Plan from build / edit / yolo respectively; after approval, Runtime, composer and later ordinary Submissions restore consistently; no extra message is needed to exit.
- A new session enters Plan from the recent permission or an explicit user choice; even when the first run is Plan, the return target is not lost; recent already overwritten by Plan must not affect this return target.
- Rejection and modification feedback keep Plan; updating the next draft around approval is not overwritten by an old exit event; body and model selection stay as they were.
- Remount, cold restore, duplicate events and phone reconnect all verify the restore result; missing historical facts cause no crash and no permission escalation.
- Add unit tests and interaction E2E before implementation; after completion, review, type/lint/architecture checks, and record unverified environments. Currently documentation only, not proof of passing the acceptance above.
