# 02 · Command-Line Reference

## Common entries

```sh
spark
spark --prompt "Task description" --cwd /absolute/path/to/project --mode yolo --json
spark doctor --json
spark skills list --json
spark commands list --json
spark plugins list --json
spark hooks trust status --workspace /absolute/path/to/project --json
```

With no arguments it enters the TUI. `--prompt`/`-p` must carry non-empty text; do not treat `-p` as a switch that needs no value, and do not use a bare positional argument in place of a prompt. `app-server` is the protocol server entry, not an ordinary Q&A command for batch tasks.

## Parameters

- `--cwd <path>`: The effective working directory of this call, used for project config, skill discovery and session ownership.
- `--mode plan|build|edit|yolo|guarded`: Explicitly specify the permission mode. `--prompt` defaults to `yolo`; old builds may lack guarded.
- `--attach <path>`: Add a local attachment, repeatable. Actual media support is also limited by the selected model.
- `--resume <sessionId>`: Resume the specified session; `--continue`/`-c` resumes the most recent session of the current directory. The two are mutually exclusive.
- `--target <objective>`: Set or advance the session goal, mutually exclusive with `--prompt`; to replace an existing goal use `--target-replace`.
- `--disallowed-tools <names>` / `--disallowedTools <names>`: Remove whole tools for this run, separated by commas or spaces; not persisted. `Bash(git *)` still removes the whole `Bash`, and is not a command matching rule.
- `--json`: Output JSON when the command supports it; not all subcommands or error paths return JSON.
- `--output-format text|json|stream-json`: Controls the output of a normal prompt, and takes precedence over `--json`.
- `--workflow-mode disabled|onDemand|alwaysOn`: Used in the current source for prompt, target and TUI; the default is `disabled`. Old builds may reject this parameter.
- `--memory-bench`: Only together with `--prompt`, turns on automatic memory extraction and waits for the extraction to end; memory must be enabled first.
- `--total-tokens-reminder on|off`: Used for prompt, target and TUI, default `off`. When on, the end of the system carries a fixed token budget line, and a remaining-amount reminder is attached when collecting input attachments; it only controls the reminder and does not limit actual usage. Valid only for this launch, not written into the session, and `app-server` rejects this parameter. For a session resumed by `--resume` / `--continue`, the system follows the prompt snapshot: a session written while it was off carries no budget line until the next compaction or model switch, and a session written while it was on keeps the budget line until then; the remaining-amount reminder is collected according to this run's parameter.
- `--agent-always-background on|off`: Used for prompt, target and TUI, default `on`. When on, the Agent tool has no `run_in_background` parameter, the subagent always runs in the background, and its result is returned in a later turn through a completion notification; when off, it returns to the shape of an optional `run_in_background`, running in the foreground when omitted. Valid only for this launch, not written into the session, and `app-server` rejects this parameter; a root session newly created by the model with CreateSession in the same process does not inherit it, and is on by default. For the rules see "Spark current implementation" in [07-subagent.md](../design/v2/tool/07-subagent.md). Whatever the switch value, `--prompt` and `--target` both wait until the background work (Agent, Bash, workflow) ends and the notification turns have finished running before outputting the result and exiting, with no timeout; see [Automation](13-automation.md).
- `--browser-use=headless`: Explicitly enable the CLI-managed headless browser; `--browser-executable <absolute-path>` can specify the browser. The latter cannot be used alone.
- `--browser-state <path>`: Used with `--browser-use=headless`, injects a read-only Playwright storage state login-state file into each session's browser context; a relative path is resolved against the launch directory. When not passed, `~/.spark/cli/browser-state.json` is loaded automatically (if it exists), and `--no-browser-state` turns off the default loading. The file can be generated with `playwright open --save-storage <file> <url>` by closing the window after logging in; login changes within a session are not written back to the file.
- `--locale auto|en-US|zh-CN`, `--no-color`, `--verbose`: Language, color and extra diagnostics.
- `--version`/`-v`: Version; `-v` is not verbose.

The plugin commands also support options such as `--scope`, `--available`, `--all`, `--keep-data`, see [Plugins](10-plugins.md). `--force-mcs` is a dedicated diagnostic option for the Anthropic interface, and is not a general evaluation switch.

Do not use `--print`, `--model`, `--settings`, `--max-turns`, `--allowed-tools` or `--permission-mode`, which the parser does not support. If a runtime limit is needed, it is controlled by the evaluation process manager. Apart from `--total-tokens-reminder`, which only controls the reminder, there is no CLI token or turn budget parameter, so do not make one up.

## JSON and streaming output

The JSON example of a normal prompt only shows the structure, and the specific fields may vary with the build:

```json
{
  "sessionId": "sess_example",
  "traceId": "trace_example",
  "response": "ready",
  "eventCount": 4,
  "projection": { "status": "idle", "turnCount": 1 }
}
```

`stream-json` is NDJSON: events are output line by line, and on normal end a result line of `type: "result"` is output. `JSON.parse` line by line, and do not treat the whole file as a single JSON object. On an unknown event type, keep the raw record; do not judge success by a fixed number of events.

Local commands such as `--prompt "/help"` may return text early, and even if `--output-format json` is passed it does not mean a normal prompt result structure will necessarily be present. Such a call can only verify that the parameters are accepted, not the complete output protocol.

stdout holds the business output, and stderr holds the diagnostics separately. An abnormal path may have only stderr; first check the process exit status, then parse the result. A process ending successfully also does not mean the task scoring passes; it must be combined with tool execution, file artifacts and an independent judging result.

## Exit and cancellation

Common parameter or run errors return exit code `1`; a successful entry usually returns `0`. A signal cancellation should record the raw exit code, signal and timeout flag, and not only be normalized to "no output". A permission denial may be handed to the model as a tool error and continue for another turn, so tool failure also cannot be detected by the process exit code alone.

For the end semantics of resume, goal and background workflows see [Sessions](06-sessions.md).
