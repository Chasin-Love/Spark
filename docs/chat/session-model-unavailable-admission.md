# Session model unavailable: unified admission and UI notice

Updated: 2026-11-05

## Background

When the trial plan (Start Plan) expires, a campaign ends, or the account / Team is switched, the account Provider (e.g.
`account:bigmodel-start-plan`) is removed from the Provider Registry, but the session-resident `modelSelection`
still points at it. Per the existing decision, an invalid selection stays "unbound" and is not auto-rewritten to another model (see
the restoreWarning boundary in `docs/v4-refactor/17-cold-resume-runtime-activation.md`).

Previously only V4 `sendText` validated before the ACK whether the Selection is in the Registry. The legacy-protocol `session/send`
(mobile remote control with attachments / Bot input), `/compact`, and `/goal` resume all relied on a hook
called `ensureModelReady` that had degraded into an empty implementation, so the input was accepted and only at the Core modeling stage did it throw
`Provider does not exist in Provider Registry: account:bigmodel-start-plan`, ending in a TurnError and entering auto-reporting.
On the UI side, the submit gate silently disabled sending and the toolbar fell back to a "select model" placeholder, with no explanation.

## Current behavior

```text
The Registry removes the session-resident Provider
        │
        ├─ CLI: every entry that creates a Turn shares prompt-turn.resolveTurnModelAdmissionMessage
        │     · V4 sendText / createSession firstInput / sendQueuedNow promotion   → ACK failed, reasonCode=modelUnavailable
        │     · V4 compact / sendGoalCommand / resumeGoal                      → same, rejected before writing the goal or touching the queue
        │     · legacy-protocol session/send, session/compact                           → -32031, data.code=SPARK_RUNTIME_MODEL_UNAVAILABLE, data.reasonCode=modelUnavailable
        │     · legacy-protocol session/goal set / replace / resume                 → same; only branches that will resume (non-Plan, no active turn) get admission,
        │       and admission precedes setTarget / updateTargetStatus: on failure the goal and history stay as-is and nothing broadcasts; show / pause / clear / no-goal resume semantics unchanged
        │     · the session model is never auto-rewritten; Core no longer throws Registry internal copy for these entries
        │
        └─ Renderer: a "model unavailable" banner derived from the selectionIssue the Model Selection View resolves from the session's original selection
              · three reasons: provider-not-found / model-not-found / account-connection-unavailable
              · same source as draftConfig being cleared and the submit gate returning null (effectiveSelection is null)
              · copy reuses zcode.error.SPARK_RUNTIME_MODEL_UNAVAILABLE; dismissible. The dismiss fingerprint = failure reason + the session's original selection
                (composerDraft.modelSelection, i.e. the View's resolution input); unrelated changes like catalog revision do not re-pop it;
                after switching to another model, if it also fails the banner must show again
              · "which banner shows" and "who owns the dismiss" for Composer banners are derived in one place, SessionPane's composerBanner,
                priority: draft has no usable model > this send failed > session model unavailable > projection lastError;
                while the model is still unavailable, the projection's provider_not_found / model_not_found and the unavailable banner are the same fact and are not shown twice;
                after dismissing the unavailable banner, the other projection errors take their turn, each dismissible
              · paths that still model in Core, like sub-agents / goal auto-resume, have their TurnError provider_not_found /
                model_not_found localized to the same copy, never leaking internal implementation
```

There is only one source of judgment: the model catalog published by the current Worker Registry (`record.app.listModels()`). When the host provides no catalog, it is let through to Core.

## Implementation entries

- CLI judgment and V4 entries: `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/prompt-turn.ts`
  （`resolveTurnModelAdmissionMessage` / `resolveModelUnavailableMessage`）、`commands/handlers/goal-compact.ts`（compact / goal）
- Legacy-protocol entry: `assertLegacyTurnModelAvailable` in `zcode-protocol/server-operations.ts`
- Renderer: `resolveSessionModelUnavailable` in `packages/ui/src/v4/composer/composerSubmissionConfig.ts`, `composerError` in `SessionPane.tsx`,
  `MODEL_NOT_IN_REGISTRY_CODES` in `ChatErrorBanner.tsx`
- Deleted: the transitional `ensureSessionModelAvailable*` and `V4CommandCoreHost.ensureModelReady` hooks

## Out of scope

- Auto-mapping an invalid selection to another plan of the same Family (a product decision, not adopted).
- Last-known-good debouncing of business error codes / 401 in trial-plan availability queries (involves fail-closed semantics, decided separately).

## Verification

- CLI unit tests: `v4-native-commands`, `v4-native-goal-compact`, `v4-native-queue`, `v4-native-session-mgmt`,
  `session-selection-protocol`。
- Desktop E2E: `conversation-session-model-unavailable-reselect` (candidate, see coverage matrix): before removing the Provider, leave a
  400 projection error, verify the unavailable banner shows first, both banners are individually dismissible, sending stays disabled after dismissing, a plain refresh does not re-pop it, and recovery after reselecting;
  then remove the reselected Provider, the banner must reappear, and recovery follows the second reselection.
- Legacy-protocol goal admission: `session-selection-protocol.test.ts` (set / replace / resume are rejected with the goal as-is when the model is unavailable, and succeed once it is available again).
