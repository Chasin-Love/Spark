# Human Intervention Notifications

## Background

When a Spark task runs in the background and enters a blocked state that needs user intervention, the user may not actively return to the window to check. Desktop notifications need to cover these blocked states, so a task never sits waiting for confirmation for a long time.

## Scope

Human intervention events that must trigger a notification:

- `permission_request`: a plain tool permission confirmation.
- `elicitation_request`: user input/choice confirmations, including `AskUserQuestion`, `ExitPlanMode` plan confirmations, and the generic Q&A mapped from the protocol layer's `interaction/requestUserInput`.

Events that do not trigger a notification this round:

- `task_complete` / `task_error`: independent complete/failure notifications already exist.
- `turn_steer_queued`, `runtime.pendingCommands`, queued prompt: these mean future input or the host queue, not the current task waiting for user confirmation.
- `apiRetry` / provider retry: an automatic retry state that needs no user action.
- `backgroundBashJobs`: a background command running state, not a task blocked on user input.
- `providerRuntimeHeaders.request`: the current product semantics is an automatic runtime header refresh before a model request; whether interactions in the official version's security check need a system notification is decided separately.

## Notification boundaries

- When the live stream receives a `permission_request` or `elicitation_request`, the renderer sends a localized notification through `IPlatformService.showTaskNotification`.
- Clicking a notification only activates the workspace/task the task lives in; it never opens or submits a dialog directly.
- Notification dedupe uses `taskId + status + requestId`, so the same request never pops twice; permission and elicitation use different `status` values for easier troubleshooting and future statistics.
- `pendingElicitations` restored from a `web-remote-replayable` snapshot only restore UI state and never re-send system notifications, so a reconnect recovery does not re-notify old blocked requests.
- The desktop `desktop-continuous` main path keeps consuming only live events and takes on no replayable recovery semantics.

## UI list semantics

The task list's "等待确认" badge means the task has a human-intervention blocked request, covering both permission and elicitation. That badge does not light the unread blue dot; unread still only means an unseen background end state or content update.

## Verification points

- Foreground/background `permission_request` keeps sending a `permission_request` notification.
- Foreground/background `elicitation_request` sends an `elicitation_request` notification.
- AskUserQuestion and ExitPlanMode share the same notification path through `elicitation_request`.
- The task list's plain view and grouped view show "等待确认" when an elicitation exists.
- A replayable snapshot restoring `pendingElicitations` triggers no extra system notifications.
