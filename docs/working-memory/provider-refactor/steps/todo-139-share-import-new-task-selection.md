# Todo139: share import reuses the ordinary new task's model and mode initialization

Status: implemented, local unit tests, browser interaction, and review complete (2026-09-12); the joint acceptance of the full share server / native first RPC is not yet complete.

## Goal and root cause

A new task created by a share import should keep the same selection behavior as the recipient's ordinary new task, including Provider, model, thinking level, and mode/permission; it must not inherit the sharer's execution settings.

Investigation baseline: local `9ea22ec1f0`; the fetched `origin/staging` is `eb71ba51c2`. The relevant new-task initialization code is identical and already contains the recent mode-inheritance fixes from `baef1544c5` and `18a963c078`. No new staging was merged for this investigation.

Current gap: `ConversationShareService.importShare()` calls `createSession()` without passing the model/mode selection; after import it directly activates a real Session. The Composer only reads the new-task preferences when `sessionId === null`; with an existing Session it reads the session selection and keeps explicit empty states. A first share import therefore skips new-task initialization and never automatically gets an ordinary new task's selection.

## Confirmed rules

| Item                     | Priority order                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------- |
| Provider, model, thinking level | the target workspace's initialized new-task draft → the most recently accepted submission's full ModelSelection → the shared default selection |
| Mode/permission          | the target workspace's initialized new-task draft → the most recently accepted submission's mode → the product default build |

- Extract or reuse the ordinary new task's initialization entry; both entries share the rules, and the default-model algorithm is not duplicated inside the share service.
- "Existing draft first" includes its explicit empty selection; a user-cleared or invalidated selection must not be mistaken for absent and auto-swapped to the default model. Reuse the current shared effective-selection resolution and validation; no separate fallback is built.
- Only the selection config is copied, never the body, editor content, mentions, or attachments; the ordinary new-task draft is never deleted or moved away.
- Preferences are read by the import's actual landing `workspaceIdentity?.trim() || workspacePath`. When a remote workspace falls back to local, the final local workspace is used and the remote source preferences are not carried over.
- Only a first-created imported task is initialized. A repeat import reusing the Session, a reopen, or a history restore never overwrites that session's saved selection and draft.
- Initialization only prepares this session's Composer draft; the later full Submission is still the execution-config commit boundary. A successful import does not mean a message was submitted and must not refresh Recent because of it.
- With no model, the Registry not ready, or a non-executable selection, the shared content can still be imported and opened; necessary initialization completes once shared reads are ready, and a valid model is chosen per the existing gate before sending. Model requests never become an import precondition.

## Ownership and sequence

```text
ordinary new task ────────────┐
                           ├→ shared new-task selection initialization
first share import → actual workspace ┘ → independent Session Composer draft
                                → user sends the full Submission
                                → the original accept, execute, and persist chain

repeat import / restoring an existing session → keep the existing Session selection and draft
```

- The Renderer owns the draft and Recent; the Host provides the shared default and effective-selection View; the import service keeps owning the atomic import of content/artifacts/Session and never touches Renderer storage directly.
- Initialization happens only once; Registry replies, import retries, and late results must not overwrite a user-edited draft or leak into a later-switched workspace/Session. Reuse the existing scope and initialization mechanism; no timeout patch or second sync state is added.
- Import and initialization can be separated; a delayed initialization must not be permanently sealed because an empty Session snapshot arrived first. The exact wiring is written down before implementation; "Session has no model" alone cannot decide this is a first import.
- shared-host, desktop continuous / mobile replayable, CommandInbox, account sync, and in-flight model binding are unchanged; no historical data migration and no batch backfill of old imported sessions.

## Key locations

- `packages/services/src/conversation-share/conversationShareService.ts`: import and Session creation.
- `packages/ui/src/root/useRootPlatformEffects.ts`: workspace/Session activation after import completes.
- `packages/ui/src/v4/composer/useDraftConfigControl.ts`: the initialization branches for ordinary new tasks and existing Sessions.
- `packages/ui/src/lib/composerRecent.ts`, `packages/ui/src/v4/composer/composerDraftStore.ts`: recently accepted preferences, draft storage, and isolation.
- [Share feature spec](../../../conversation-share-v1.md), [Todo71](todo-71-persistent-composer-draft-and-submission-state.md): align the first-share-import boundary before implementation without overturning the existing historical empty-selection protection.

## Execution and acceptance

- [x] Update the relevant specs, fixing the shared initialization entry, the first-import marker, and the activation sequence; test first, then implement.
- [x] In the same workspace compare ordinary new task / share import: existing draft, Recent only, shared default only; model identity, thinking level, and mode match; an empty draft's intent is never filled with defaults.
- [x] Cover no available model, delayed Registry readiness, invalidated selection, and user edits before the reply; content opens and initialization never overrides user intent.
- [x] Cover the actual target workspace, remote falling back to local, and same path with different identities; the original ordinary draft body and config are preserved.
- [x] Cover repeat import and reopen: the Session draft / saved selection is kept, tasks with continued conversations are not reset, and Recent is not updated on import.
- [ ] Interaction cases verify the toolbar's model/level/mode after the import opens, plus the first submission's full modelSelection/mode and share context_refs, not just menu copy; keep the existing E2E pending / promotion rules.
- [x] Batch-run the relevant unit tests, browser or runnable E2E, types, lint, and architecture checks; re-review all requirements plus ordinary new task / history restore regressions, record multi-end verification limits, then commit.

During the investigation, 27 existing import-service and Composer-initialization tests passed; they prove the current related boundaries, not that this Todo is implemented or the new behavior accepted.

## 2026-09-12 implementation and re-review

10 groups of real Hook and browser runs passed, verifying Root/Recent/default, explicit empty selection, delay and user pre-emptive changes, actual identity, and repeat import not overwriting. The first modelSelection/mode was verified with the real freeze function; context_refs preservation was checked through code review and existing unit tests; the full share server → native RPC was not actually run, and that acceptance item remains open.

Batch evidence, existing failure classification, and multi-end limits are in [this round's review record](../research/todos-136-139-140-review-20260912.md). Untested scope is not written as passed; no automatic push.
