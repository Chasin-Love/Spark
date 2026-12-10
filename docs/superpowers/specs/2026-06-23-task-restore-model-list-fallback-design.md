# Task Restore Model List Fallback Design

## Background

A historical task's persisted model may no longer be among the currently available models. The previous restore logic used
the first provider snapshot item as the automatic fallback in `useTaskRestore`, but the provider
snapshot is a low-level registry view, not equivalent to the user model dropdown, and not necessarily acceptable to the host
runtime.

Real logs showed: the UI picked `builtin:bigmodel/GLM-5.2` as the provider snapshot
fallback, but the host judged that session model unavailable, while the toolbar still echoed the historical
`builtin:bigmodel/GLM-5.1`。

## Goal

When a historical task model is confirmed unavailable, the automatic switch should reuse the first selectable model in the model list,
that is, the first item the user can currently see and pick in the toolbar dropdown.

## Design

- The task restore resolution layer only judges whether the task-local model is available; it no longer picks a fallback
  model from the provider snapshot itself.
- The task restore / send resolution layer, once the historical model is confirmed unavailable and no explicitly visible model
  fallback exists, no longer passes the old model to the runtime as a resume hint.
- The toolbar model auto-positioning restores what the active task can use: when the current model is not in `modelSelectGroups`,
  whether it comes from a native model or a custom provider,
  `modelSelectGroups[0].items[0].value` is used as the fallback.
- The automatic switch goes through the existing `handleModelValueChange` chain, keeping the semantics of UI selection, provider sync,
  task config and runtime hint consistent.
- If the model list has no selectable model at all, no automatic fallback happens and the existing unavailable hint stays.

## Non-Goals

- No new host RPC is introduced to query the runtime's first available model.
- The task restore lib does not depend on toolbar components.
- The user's manual model-switching behavior is unchanged.

## Verification

- Unit tests cover falling back to the model list's first item when the active task's current model is unavailable.
- Unit tests cover that task restore, once the model is confirmed unavailable, no longer uses the provider snapshot's first item.
- Run the related vitest, `pnpm typecheck`, `pnpm lint`.
