# 04 · Tools and Evaluation Config

The tool set is jointly determined by the build, the model capabilities, the run config, plugins, MCP and the host. Do not write the number of tools in one run as a fixed product contract, and do not treat the tool names the model lists by itself as the registry list.

## Confirm whether a tool is available

Common capabilities include file reading and editing, command execution, web access, skills, subtasks and session control. The actual names are as in the request sent to the provider and the run events. When the tool surface needs a strict comparison, record the `tools` field of the request on a controlled test provider, and save the tool schemas; a production request may contain task content and credential-related information, which must be handled as sensitive data before archiving.

Tool appearance, permission allowance and execution success are three conditions:

```text
Config and registration filtering -> tool declarations in the model request -> the model initiates a call
-> parameter validation, permissions and hooks -> actual execution -> tool result -> model reply
```

The embedded search branch can hide the standalone Glob/Grep tools when Bash is available. After Bash is disabled, the search tool surface may change; disabling one tool does not allow inferring that some capability disappears completely.

## Non-interactive task template

```sh
spark --prompt "Task description" --cwd /absolute/path/to/task --mode yolo --disallowed-tools "AskUserQuestion EnterPlanMode ExitPlanMode" --json --no-color
```

An ordinary `--prompt` has no interactive approval client. Tools that need a question or an approval may fail. For a task that needs no human intervention, removing the above tools avoids entering the plan or question flow; this changes the experimental conditions, and should be recorded in the evaluation config. `yolo` also does not guarantee that all tools that declare a mandatory confirmation can run.

Whether to disable subtasks, memory, skills, MCP, plugins and workflows is decided by the task protocol. When disabling subtasks, `features.subagent` can be turned off at the same time and `Agent Task` removed. The current source can use `--workflow-mode disabled`; old builds should first detect parameter support, and it should not be added unconditionally.

`--disallowed-tools` removes whole tools at the tool registration layer, suitable for fixing the experimental tool surface. `permission.disallowedTools` in the config belongs to the permission judgment, and should not be treated as its equivalent replacement; in particular, one cannot assume that all permission configs constrain `yolo`.

Removing WebSearch/WebFetch cannot cut the network: Bash, MCP, plugins or the browser may also access the network. Network, file system, process and resource limits should be enforced by the task container or the operating system.

## Minimal acceptance

In a throwaway workspace, run a specified file-writing task and a command task. Check the actual file content, the tool results and the process status, then have an independent script judge whether it succeeded. Also run a denial scenario once, to confirm the restriction actually takes effect. Evaluation scoring cannot rely on the model's last sentence "done".

Training data should keep the real tool calls and results, including denials, timeouts and failures; do not fill the model's paraphrase of a tool into a successful call. For the output and trajectory notes see [Batch tasks](13-automation.md).
