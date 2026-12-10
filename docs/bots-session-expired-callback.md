# Bot Expired Session Callback Hint

## Background

A Bot user may click a button on an old message or keep sending messages on an inactive active task. In that case the Spark Agent protocol layer returns `Session not found: <id>` / `Session is not active: <id>` when resuming the task. The old logic wrapped the low-level error as "处理机器人回调失败" ("failed to handle the bot callback"), leaving the user with no idea what to do next.

## Approach

- When the provider callback path hits a session missing or inactive error, it does not return the low-level session id to the user directly.
- The user-facing hint should say "当前任务会话已失效" ("the current task session has expired") and guide the user to send `/new task` to create a new task.
- Logs keep the original error, making it easier to troubleshoot task index, workspace identity, remote connection or session store inconsistencies.
- When a normal message hits the same kind of error on the background prompt path, the same friendly hint is used, so the error does not leak from the background path.

## Acceptance

- `Session not found: <id>` from a Bot callback no longer appears as user-visible text.
- The user-visible reply contains the `/new task` guidance.
- The task/session protocol, workspace identity and remote continuous/replayable semantics are unchanged.
