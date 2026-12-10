# 09 · Hooks

A hook is a local program that runs on session or tool events, and can record events, add context or block a call. User config, project config and plugins may all provide hooks; a project hook needs extra trust.

## Events and minimal config

Supported: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`.

Each tool call generally runs only one of `PostToolUse` and `PostToolUseFailure` (when a step after the hook run throws, `PostToolUseFailure` runs once more). `PostToolUseFailure` runs when the tool result is an error, for example a Bash non-zero exit, a timeout, or MCP returning `isError`. In this case the `error` in stdin is the error body the model sees, and there is no `tool_response`. An exit of 1 from grep, rg and the like means no match, is not an error, and `PostToolUse` still runs.

Enable explicitly in the run config:

```json
{
  "hooks": {
    "enabled": true,
    "events": {
      "PreToolUse": [
        {
          "matcher": "Bash",
          "hooks": [
            {
              "type": "process",
              "command": "node",
              "args": ["/absolute/path/to/guard.mjs"],
              "timeoutMs": 10000
            }
          ]
        }
      ]
    }
  }
}
```

This example requires an external Node. `guard.mjs` reads the stdin JSON, and the following example is used to verify the denial path, and will deny all matching Bash calls:

```js
let input = "";
for await (const chunk of process.stdin) input += chunk;
const event = JSON.parse(input);
if (event.hook_event_name === "PreToolUse") {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Bash is forbidden in this test.",
      },
    }),
  );
}
```

This is a hook protocol example, not a complete security policy. Other tools may still produce file or network side effects.

## Project hook trust

A hook placed in the project run config is untrusted by default. Turning on `hooks.enabled`, opening the project or using yolo will not trust it automatically.

```sh
spark hooks trust review --workspace /absolute/path/to/project --json
spark hooks trust grant --workspace /absolute/path/to/project --hook-digest SHA256_FROM_REVIEW
spark hooks trust status --workspace /absolute/path/to/project --json
spark hooks trust revoke --workspace /absolute/path/to/project --hook-digest SHA256_FROM_REVIEW
```

First review the command and the source, then use the digest returned by review. When the current declarations need to be authorized in a batch, use `--all-current --bundle-digest SHA256_FROM_REVIEW`; do not omit the digest bound to the current content.

```text
Project hook found -> untrusted, execution skipped -> review -> grant
-> executable on the next natural event
Declaration changes -> digest changes -> untrusted again
```

Trust binds the workspace identity and the declaration content. A SessionStart that was already skipped is not re-run in the current task, so create a new session when verifying. A corrupted trust store fails closed, and `status` returns the reason; first back up and restore the store per the diagnostics, and do not treat corruption as "authorized".

## Input, output and errors

stdin contains the event name, session, working directory and related tool information; compatible fields may contain both camelCase and snake_case. Read only the fields the current event needs.

A synchronous `PreToolUse` can return `allow`, `ask`, `deny`, `updatedInput` and `additionalContext`. Exit code `2` expresses a block; other failures, timeouts and illegal output produce diagnostics, and not all anomalies can be treated as a reliable denial. With multiple hooks, the final result needs to be checked through the event records.

`type: "command"` supports shell commands and asynchronous execution. The background output of `async: true` cannot be used to synchronously block or rewrite this tool input; use a synchronous hook when those effects are needed. The unit of `timeoutMs` is milliseconds, and that of the compatible field `timeout` is seconds.

The matcher is not always a regex: `Write|Edit` goes through an exact tool name list; only when it contains other regex syntax does it enter regex matching. Different events have different match targets: tool events match the tool name, and SessionStart matches the start source.

Plugins can also contribute executable hooks. When troubleshooting, check both the plugin enabled state and the hook source; do not infer from a switch in the user config alone that all plugin hooks are off. A batch task should record the declarations actually loaded and the trust state.
