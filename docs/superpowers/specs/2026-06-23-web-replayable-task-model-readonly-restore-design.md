# Web Replayable Task Model Readonly Restore Design

## Background

When mobile Web remote control opens a historical task, it restores via the `web-remote-replayable` snapshot. Currently,
when no explicit model param is given, `getTaskSnapshot` backfills the historical model from the task index before calling
`session/resume`. If the historical model's exact provider/model is no longer available in the current registry,
the service layer throws `SPARK_RUNTIME_MODEL_UNAVAILABLE`.

Desktop `desktop-continuous` already degrades this error in a UI helper: it restores the historical display
and asks the user to pick a currently available model before resuming the chat. Mobile has no equivalent degradation, so the first-screen snapshot fails outright,
the outer catch rewrites the error as a runtime string, and it ends up displayed as a plain chat error banner.

## Goal

Optimize only the restore path of mobile `web-remote-replayable` opening a task: when the historical model is unavailable it can still show the historical messages,
and real runtime restore is deferred until the user or the toolbar selects an available model. Desktop
`desktop-continuous` behavior stays unchanged.

## Design

- Add a mobile-specific restore policy to the task snapshot params:
  `resumeModelPolicy: "task-index" | "ui-resolved-only"`。
- The default policy is `"task-index"`, keeping current behavior.
- Only when `clientMode === "web-remote-replayable"` and the policy is
  `"ui-resolved-only"` does `forgeTaskServiceAdapter.getTaskSnapshot` stop backfilling
  the historical model from the task index.
- `useTaskRestore` in the mobile replayable branch: if the pre-restore model resolution shows the historical model unavailable
  and there is no visible model fallback, the first-screen snapshot uses `"ui-resolved-only"`.
- `useTaskRestore` in the mobile replayable branch: if the provider snapshot has not hydrated yet, it
  also uses `"ui-resolved-only"` first. The UI cannot yet reliably judge whether the historical model is available, so the old model hint
  must not be passed to the runtime early; the toolbar re-judges once the model list hydrates and auto-switches to the first visible available model.
- When the provider snapshot is not hydrated, the UI's task meta may not be in the store either; even if no historical
  model hint was resolved locally, the host must first be forbidden from backfilling the old model from the task index.
- The provider snapshot may also have been hydrated early by another workspace while the current task meta still has not entered
  the UI store. As long as the mobile replayable pre-restore task meta source is `missing`, the first-screen snapshot
  likewise uses `"ui-resolved-only"`, preventing the host from backfilling the old model from the task index before the UI fallback judgment.
- The same read-only restore branch skips the subsequent `resumeTask`, preventing it from backfilling the same unavailable model from the task index again.
  The UI uses the snapshot meta to finish the historical display and keeps the task-scoped
  `SPARK_RUNTIME_MODEL_UNAVAILABLE` state.
- After mobile `web-remote-replayable` opens a task, follow-up read-only snapshot syncs triggered by stream events / session events / gap recovery
  also use `"ui-resolved-only"`. These syncs only calibrate
  UI messages, the queue, and run state, and must not backfill the historical model from the task index again after the user already switched to an available model.
- Once the toolbar auto-switches to the first visible model or the user picks one manually, subsequent sends keep going through the existing
  task config model restore chain.

## Boundaries

- Do not modify the historical-session hard validation of `forgeAgentService.resolveRuntimeModelConfig`.
- Do not silently switch a historical session to the registry's first model.
- Do not change the snapshot, resume, queue, or stream semantics of desktop `desktop-continuous`.
- Do not sink task/model business state into the relay or desktop main.

## Verification

- UI unit tests cover that the mobile read-only restore snapshot params include `resumeModelPolicy: "ui-resolved-only"`.
- UI unit tests cover that mobile uses read-only restore when the provider snapshot is not hydrated even without a local historical model hint,
  and desktop does not use this policy.
- UI unit tests cover that mobile still uses read-only restore when the provider snapshot is hydrated but the task meta has not entered the UI,
  and desktop does not use this policy.
- UI unit tests cover that mobile replayable follow-up snapshot syncs carry
  `resumeModelPolicy: "ui-resolved-only"`, and desktop does not change the session read path.
- Service unit tests cover that `web-remote-replayable` does not backfill the historical model from the task index under this policy.
- Regression unit tests cover that default `web-remote-replayable` still backfills the task index model.
- Run `pnpm typecheck` and `pnpm lint`.
