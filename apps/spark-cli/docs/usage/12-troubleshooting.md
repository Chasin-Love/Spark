# 12 · Troubleshooting

## First collect the minimal evidence

Save `--version`, `doctor --json`, the build commit or artifact SHA-256, the full argument array, the effective working directory, the exit code, the signal, stdout, stderr, and the redacted config. Reproduce first in an isolated environment, to avoid changing the config and sessions of daily development.

## Startup or config failure

- `Unknown option`: The parameter does not belong to this build. Confirm whether parameters of other CLIs such as `--model`, `--settings`, `--max-turns` were brought in; a parameter of the new source may also not have entered the old artifact yet.
- Model missing or config change has no effect: Check the personal provider file, the default model selection, the API type and the Key; a migrated source build does not re-read the old `model/provider` settings every time. See [Configuration](03-config.md).
- Part of the config is ignored: Check the JSON syntax and the field diagnostics. Fields such as MCP and hooks have independent validation, so do not attribute all problems to credential errors.
- The build can start but resources are missing: Keep the resources adjacent to the bundle, and confirm the dependencies and preparation steps are complete; `doctor` does not verify all plugins, models or external programs.
- Platform or execution failure: Check the CPU architecture, the system version and the execute permission. Windows uses `.exe`; external hook/MCP dependencies are installed separately.

## A tool produced no result

- `… requested permissions to use <Tool>, but you haven't granted it yet.` or `No permission client configured` (guarded mode): This call needs approval, but the prompt has no interactive client. Check the mode, the tool and the hook decisions.
- Only a plan is output: Check whether plan mode was triggered; for unattended tasks remove the plan and question tools that are not needed per the [tool config](04-tools.md).
- A project hook does not run: Check enabled, the matcher, the trust state and whether the event occurred naturally; after trust is granted, a skipped SessionStart is not re-run.
- The plugin list is empty: Check the plugin master switch, the resource preparation and the diagnostics. The current version can list directly, and does not require sending a model request first.
- A call fails after the MCP registration: Check the service authentication, protocol, external dependencies, permissions and timeout separately; a tool name listed by the model does not constitute execution evidence.

## Output and run records

A local command such as `/help` may return text, and cannot be used to verify the JSON structure of an ordinary prompt. `stream-json` should be parsed line by line and the final result line checked. On an abnormal exit, a cancellation or truncated output, do not piece together a false success result.

Debug logs may contain task text, paths, tool output and model requests. The default model-io log has compression, trimming and retention caps; missing history cannot be recovered from the summary. See [Run records and training trajectories](13-automation.md).

When the trajectory conversion reports `model-io request.body must contain a messages array.`, check whether the raw record kept `request.body.messages`. This error was reproduced this time on the current default log; a file whose conversion failed cannot be used as a complete training sample, nor can the message structure of another layer be used to force-complete it. When complete data is needed, keep the actual provider requests and responses at the collection end.

When submitting a problem, provide a minimal reproducible task and redacted evidence. Remove API Keys, login tokens, cookies and private content; keep the field structure, error codes and the necessary tool results.
