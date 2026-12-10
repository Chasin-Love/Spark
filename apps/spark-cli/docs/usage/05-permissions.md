# 05 · Permissions

Specify `--mode` explicitly when launching a non-interactive task, and do not rely on the defaults of the user config or an interactive terminal. `--prompt` uses `yolo` by default.

## Mode semantics

- `plan`: Restricts ordinary writes and command execution, mainly for analysis. It is not an OS-level read-only sandbox; the current implementation also allows some non-destructive MCP and session control capabilities.
- `build`: Ordinary writes and tools with side effects usually need approval.
- `edit`: Workspace file editing usually needs no approval, and the rest follows the build judgment.
- `yolo`: Ordinary tools skip the permission prompt, suitable for isolated unattended tasks.
- `guarded`: Supported by the current source. Ordinary calls use a relaxed policy, and dangerous commands still need approval each time; not suitable as an "auto-approve" mode for unattended tasks. Old builds may not support it.

`auto` is an internal reserved value, not a usable CLI auto mode.

## Why yolo may still refuse

Tool-level interaction requirements, `alwaysAsk`, the independent Plan state, workspace hook trust and hook interception each have their own rules. yolo cannot be simplified to "any code is executed unconditionally". The ordinary deny/allow rules in the config also cannot replace OS isolation.

```text
Tool not registered -> cannot be called
Tool registered -> validation and permission judgment -> allow / ask / deny
ask + no approval client -> tool fails
allow + hook blocks -> tool fails
Execution succeeds -> the task artifacts still need to be verified
```

This diagram describes the user-observable results, and does not represent the strict call order of every internal check. For details, follow the [permission service](../../packages/core/src/permission/service.ts) and the tool executor.

## Verify permissions

Test Read, Write and Bash with a throwaway directory. For ordinary built-in file tools, plan should reject writes and edit can write files; a build write approval may fail in a prompt with no client. When using custom tools, plugins or MCP, their capability declarations and permission rules must be verified separately.

When approval is needed but the prompt has no approval client, the tool is rejected, and the model receives `Forge requested permissions to use <Tool>, but you haven't granted it yet.` (Write / Edit write `…to write to <file_path>…`); in guarded mode this call fails directly, with the error `No permission client configured`. When these two cases appear, check whether the current mode and the tool need interaction. Do not solve it merely by prompting the model repeatedly. Remove the interactive tools that are not needed, or choose an interactive entry that has an approval client.

After a tool is rejected, the model may still continue to answer, and the process may also return `0`. Check the streaming events, tool results and file artifacts together. When a certain kind of tool needs to be intercepted by parameter, a synchronous `PreToolUse` hook can be used, but a simple command regex is not a complete sandbox, see [Hooks](09-hooks.md).
