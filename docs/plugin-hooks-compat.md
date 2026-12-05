# Plugin Hooks Compatibility Spec

## Background

Spark already supports official plugins, inline plugins, skills, commands, MCP servers and plugin-level hooks. Existing plugins, represented by `superpowers`, usually write startup context injection in `hooks/hooks.json`, using shell command hooks, plugin root directory variables and the `additionalContext` output of `SessionStart`.

This spec defines the compatibility boundary of Spark for plugin hooks. The goal is to make `.zcode-plugin/plugin.json` plugins first-class while staying compatible with the discovery order of Claude / Codex plugin manifests.

## Manifest discovery order

The plugin root directory looks up the manifest in the following order:

1. `.zcode-plugin/plugin.json`
2. `.claude-plugin/plugin.json`
3. `.codex-plugin/plugin.json`

`.zcode-plugin` always takes priority; when an external plugin contains both Claude and Codex manifests, the Claude manifest takes priority over the Codex manifest. This order is used to read plugin metadata, skills / commands / MCP / hooks declarations and the plugin id.

## Hooks discovery

After a plugin is enabled, Spark collects the plugin hooks in the plugin discovery phase and merges them into the runtime hooks:

### Trust boundary

- Plugin Hooks share the enable/disable state with the plugin itself; after a plugin is disabled, new sessions no longer inject its Hooks, and the settings page still shows the declarations read-only.
- Currently enabled third-party marketplace plugins, like official plugins, can execute `command` shell Hooks, and the child process inherits
  the Agent process environment. This means "enabling a plugin" also grants it the ability to run local commands and read inherited environment variables.
- The current version has no separate Hook trust switch or per-plugin Hook authorization. The install source, plugin code review and plugin enable/disable are
  the existing security boundary; if workspace trust is introduced later, it must intercept uniformly before runtime injection, not only hide things in the settings page.

- Automatically read the standard location `hooks/hooks.json`.
- Read the `hooks` field in the manifest as a supplement; supports a relative JSON file path, an inline hooks object, or an array of both.
- `hooks/hooks.json` uses the wrapper structure `{ "description"?: string, "hooks": { ... } }`.
- Manifest inline hooks directly use the `{ "SessionStart": [...] }` structure.
- The standard `hooks/hooks.json` loads automatically; the manifest should not point to the same file again, and on repeats a diagnostic is recorded and it is skipped.
- Only hook events supported by the current Spark runtime are loaded; unknown events log a warning and do not block plugin loading.

Plugin hooks enter the runtime only after the plugin is enabled. User/project hooks run first, plugin hooks run after. Hook deduplication across different plugins must include the plugin root directory, to avoid multiple plugins using the `${SPARK_PLUGIN_ROOT}` or `${CLAUDE_PLUGIN_ROOT}` templates overwriting each other.

## Hook types

Spark keeps the existing `process` hook and adds the compatible `command` hook:

- `process`: argv form, `command` is the executable and `args` is the argument array.
- `command`: shell string form, `command` is handed to the system shell to execute.

`command` hook supported fields:

- `command: string`
- `timeout?: number`, in seconds, compatible with the Claude hook config.
- `timeoutMs?: number`, in milliseconds, preferred internally by Spark.
- `statusMessage?: string`
- `async?: boolean`

`async: true` uses fire-and-forget semantics: the runtime continues immediately after starting the command and does not read its stdout for decisions,
so a background hook cannot block, modify tool input or inject context; completion and failure still emit hook lifecycle events.

## Plugin variables

The plugin hook child process is injected with the following environment variables:

- `SPARK_PLUGIN_ROOT`: the current plugin install root directory.
- `SPARK_PLUGIN_DATA`: the current plugin persistent data directory.
- `SPARK_PLUGIN_ID`：`<name>@<marketplace>`。
- `SPARK_PLUGIN_NAME`: the plugin manifest name.

For compatibility with existing plugins, the following are also injected and substituted:

- `CLAUDE_PLUGIN_ROOT`
- `CLAUDE_PLUGIN_DATA`

`${SPARK_PLUGIN_ROOT}`, `${SPARK_PLUGIN_DATA}`, `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}` in the command string are replaced with the corresponding paths before execution. The replacement values come from the root / data path resolved in the plugin discovery phase, not read from the user environment.

## Hook stdin compatibility fields

The Spark runtime internally keeps using the camelCase `HookInput` as the main contract; the
stdin received by the plugin hook child process must additionally carry the snake_case aliases commonly used by the Claude Marketplace, so scripts that only read the old fields can
run, without breaking Spark's own fields:

| Spark field      | Claude compat alias | Applies to events                                                         | Notes                                     |
| ---------------- | ----------------- | ------------------------------------------------------------------------- | ----------------------------------------- |
| `hookEventName`  | `hook_event_name` | All events                                                                | Existing compat field, kept.              |
| `sessionId`      | `session_id`      | All events                                                                | Existing compat field, kept.              |
| `toolName`       | `tool_name`       | `PreToolUse` / `PermissionRequest` / `PostToolUse` / `PostToolUseFailure` | Lossless alias.                           |
| `toolInput`      | `tool_input`      | `PreToolUse` / `PermissionRequest` / `PostToolUse` / `PostToolUseFailure` | Lossless alias, keeps the raw input shape. |
| `toolCallId`     | `tool_use_id`     | `PreToolUse` / `PermissionRequest` / `PostToolUse` / `PostToolUseFailure` | Lossless alias, uses the current Spark tool call id. |
| `toolResponse`   | `tool_response`   | `PostToolUse`                                                             | Full structured output of a successful tool. |
| `isInterrupt`    | `is_interrupt`    | `PostToolUseFailure`                                                      | Marks whether the error came from an interrupt. |
| `transcriptPath` | `transcript_path` | All events                                                                | Temporary transcript file path of the current session. |

`PostToolUse` also keeps Spark's `toolResultPreview`, but Claude-compatible scripts must read the full
`tool_response`; the preview cannot replace the full structured result. `PostToolUseFailure.error` is fixed as a string externally.

## Hook output

Spark continues to support the standard `hookSpecificOutput`:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "SessionStart",
    "additionalContext": "..."
  }
}
```

For compatibility with other plugin runtimes, it also accepts:

- top-level `additionalContext`
- `additional_context` in the Cursor hooks output format

These two fields are normalized into the `additionalContext` of the current hook event, then injected into the runtime's `hook_context` system reminder.

The `source` values and matcher match values of `SessionStart` are `startup`, `resume`, `fork`, `clear`, `compact`:

- `fork`: used when a forked child session is opened before the first input, and `resume` afterwards. A hook whose matcher is only `startup|resume` does not run then; context copied from the parent session is still in the child session.
- `compact`: runs once on every compaction (manual, auto, reactive).
- Lifecycle Hook context is written into the session and replayed as-is after a cold restore. The bodies of `startup`, `resume`, `fork` are not written again when identical to the most recent SessionStart context in the session; `compact` is compared only against the part of history kept by compaction. For the full rules see `apps/spark-cli/docs/design/v2/hooks.md` 「生命周期 Hook 上下文的持久化」 (persistence of lifecycle Hook context).

## Claude Code tool compatibility

When Spark is compatible with Claude Code plugins, tool name conversion must land in the structured runtime layer, not by appending prompt text for individual plugins:

- `Task` is exposed as a Claude Code compatible tool name, delegating underneath to the Spark `Agent` subagent handler; the two share schema, permission capability, result budget and background task semantics.
- When no subagent port is configured, neither `Agent` nor `Task` is registered; when a child agent is forbidden from recursive subagents, both `Agent` and `Task` are filtered out of the available tool list.
- `toolName` in the tool hook stdin keeps the actual tool name; the hook matcher matches using compat aliases, so `Agent` can hit a `Task` matcher and `Task` can also hit an `Agent` matcher.
- If `ApplyPatch` is re-enabled, the hook matcher can be compatible with the `Write` / `Edit` matchers of Claude Code plugins, without changing the actual toolName.

For the full boundary of Subagent compatibility see `docs/subagent-compatibility.md`.

## Built-in Superpowers

`superpowers` is released as an official built-in plugin:

- Uses `.zcode-plugin/plugin.json` as the main manifest.
- Off by default; skills/hooks are injected into the runtime only after the user explicitly enables it.
- Provides `skills/` and `hooks/hooks.json`.
- The `SessionStart` hook injects the `using-superpowers` context on `startup|clear|compact`. It runs after every compaction; the previous copy has been replaced by the summary, so usually another is written, and it is skipped only when an identical one is already in the kept history.
- Spark does not append a dedicated tool mapping to the Superpowers `SessionStart` output; `Task` / `Agent` compatibility is handled by the generic tool registration and the hook matcher alias layer, so the external `.claude-plugin` form of Superpowers needs no changes to the original plugin files.

Superpowers plugin skills support both bare names and fully qualified aliases. The model context prefers showing `superpowers:<skill>`, and the bare name is kept only as a compat alias.

The official plugin packaging path must cover both the CLI SEA and the Electron desktop runtime bundle, and the default enable policy of the management page and runtime stays consistent.
When official plugins are seeded into the user cache the executable bit must be preserved; executable wrappers/scripts under `hooks/` must not be written to disk as `0644`, otherwise macOS/Linux reports `permission denied` when executing directly at `SessionStart`.

## Verification

After implementation it must cover:

- Priority of the `.zcode-plugin`, `.claude-plugin`, `.codex-plugin` manifests.
- Automatic loading of `hooks/hooks.json`.
- Merging of the manifest `hooks` file and inline hooks.
- `command` hooks execute through the shell and receive the Spark / Claude compatible environment variables.
- The `additionalContext` of `SessionStart` is injected into `hook_context`.
- The `Task` tool can schedule a Spark subagent as a Claude Code compat alias.
- `Agent` / `Task` hook matcher aliases are interchangeable, and the hook input keeps the actual tool name.
- The `superpowers` official plugin is off by default; after explicit enabling it exposes skills/hooks.
- `Skill(skill="superpowers:test-driven-development")` can load the Superpowers skill, and the bare name still works.
- Superpowers `SessionStart` is no longer injected with a dedicated Spark tool mapping.
- Hook wrappers such as `hooks/run-hook.cmd` in the official plugin cache stay executable.
- `pnpm typecheck`
- `pnpm lint`
