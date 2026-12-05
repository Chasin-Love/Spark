# Command Center

## CLI Process Identity

The CLI command name stays `zcode`, for compatibility with the existing npm `bin`, scripts, help and doc examples. The process name of the normal CLI and Agent stays `zcode-cli`; an MCP plugin process started through `__zcode-plugin-host` uses `zcode-mcp-<plugin-name>`, so a plugin host is not mistaken for an Agent in process viewing tools.

The entry layer first selects a role by the startup subcommand, then sets `process.title` before loading the bootstrap, TUI, provider, storage or plugin modules. The plugin name is taken from the part before `@` of the existing `SPARK_PLUGIN_ID`, with leading and trailing whitespace removed and lowercased; the name must match `[a-z0-9][a-z0-9._-]{0,127}`. When missing or invalid, `zcode-mcp` is used, and the name is not guessed from the file path. This value is for display only and takes no part in permission or plugin identity decisions. A normal command keeps `zcode-cli` even when the plugin ID environment variable is present.

This behavior adds no environment variable and does not depend on the platform shell or binary file name; the normal Node bundle, the `tsx` development entry and the SEA binary share the entry naming logic. Storage migration and `--prepare-storage` are not renamed, to avoid affecting the Host Worker that carries them. How OS tools display and truncate the name is still limited by the platform.

`zcode doctor --json` must report both `cli.processName` and `runtime.processTitle`, and plain `zcode doctor` output should also show the current process name, so that scripts and manual diagnosis can verify that the actually running process applied this contract.

Spark's slash command entry is placed on the CLI/bootstrap side, not the TUI side. The TUI only hands user input to a `submitPrompt` function and renders progress based on runtime events.

For the TUI slash command candidate list see [`tui-slash-command-suggestions.md`](./tui-slash-command-suggestions.md). The candidate list only consumes the read-only command surface exposed by the command center and does not own command execution logic.

Currently registered built-in commands:

- `/btw <question>`: answers a short side question out of band; does not create a normal turn, does not write the question or answer into the main session context, and does not interrupt the running main turn. See [`btw-side-question.md`](./btw-side-question.md) for details.
- `/compact [instructions]`: goes through the existing core manual compact path, and allows additional summary instructions.
- `/expert [status|resume|stop|<task>]`: starts or manages the expert workflow; with a task it switches the current session to `yolo` by default and schedules multiple agent activities through the workflow runtime.
- `/effort [list|<level>]`: queries or switches the reasoning/thinking depth of the current session; the available levels come from the reasoning metadata of the current model catalog/config. The interactive TUI selects in the composer with a candidate popup similar to `/model` and submits an explicit `/effort <level>`. `/variant` is an input-compatible alias.
- `/fork [latest|checkpointId]`: forks a new session from a workspace checkpoint; with no argument or `latest` it uses the latest checkpoint, and with an argument it forks by checkpoint id.
- `/help [command]`: shows slash command help locally and read-only; creates no session, makes no model request and touches no external I/O. With an argument it shows only the usage of the target command, and the argument may be given with or without the leading `/`.
- `/login`: logs in with the ZCode/Z.AI CLI OAuth device flow; the command layer calls the bootstrap login service and does not create a normal model session. After Init returns the authorization URL it must immediately show the link through an assistant transcript message, so that in SSH/remote terminal scenarios the browser is not opened only on the host machine with the user unable to see a copyable link.
- `/locale [auto|en-US|zh-CN]`: queries or switches the current UI language and persists the requested value to the config file; `/language` is an input-compatible alias.
- `/logout`: clears the ZAI login state in the shared credential store; does not create a normal model session.
- `/mcp [list|status|connect <server>|disconnect <server>]`: queries or manages the connection state of MCP servers visible to the current session; the command layer only calls the MCP management interface exposed by the app/server.
- `/mode [plan|build|edit|yolo]`: queries or switches the permission mode of the current TUI session; typing `/mode` in the interactive composer opens a local popup of the same form as `/model`, and the selected item submits an explicit `/mode <mode>`; `edit` automatically accepts file editing tools such as `Write`, `Edit` and `ApplyPatch`, while other high-risk or non-edit operations are still confirmed under the build policy; `auto` can be displayed but cannot be switched into from the TUI for now.
- `/model [list|main|lite|provider/model]`: queries or switches the main model of the current session; the selectable models come from `model.main`, `model.lite` and all configured `provider.*.models`, and the state is saved by the app/server, with the TUI holding no model state.
- `/new`: starts a new root session and switches the subsequent prompts of the current TUI to that session. This command sends no model request, does not restore the most recent session, and does not copy the old session's transcript or checkpoint; session runtime config such as permission mode/model is re-initialized from the current CLI/TUI config. When creation fails the error bubbles up and the TUI shows it as a normal command failure. `/clear` is its alias and the behavior must be exactly the same.
- `/resume [sessionId]`: with an argument restores the specified session; with no argument restores the most recently active root session of the current directory. Here `sessionId` is a Spark session id, usually of the form `sess_...`, corresponding to the `sessionId` field in CLI JSON output, not a `traceId`, `turnId`, `messageId` or `toolCallId`. `/continue` is an alias of `/resume`.
- `/rewind [latest|checkpointId]`: goes through the core checkpoint/rewind path, to view the latest checkpoint or restore workspace files by a target checkpoint.
- `/skill`: read-only lists the skills discoverable in the current working directory; creates no session, makes no model request and does not call the `Skill` tool.
- `/skill <name> [task]`: forces the next prompt to load the specified skill first and then continue the task.
- `/workflow [what the workflow should accomplish]`: a built-in prompt-type command, on the same path as `/init`: the TUI/headless only recognizes the name and hands the original text to `submitPrompt`, and the bootstrap builtin prompt resolver expands it into a prompt of "first load the built-in `dynamic-workflows` skill with the `Skill` tool, then write a script that calls `CreateWorkflow`" (`$ARGUMENTS` replaced). The command body and the skill both ship built into the CLI and do not depend on any plugin; on the App protocol side it is gated by the dynamic workflow gray-release gate (`docs/dynamic-workflow/launch.md` "Gray release"); the TUI/headless is governed by the process argument `--workflow-mode`, and with the default `disabled` the `/` panel and `/help` do not list this command, hand-typing it in the TUI gives a local hint without sending to the model, and headless reports an error and exits 1. `workflow` is a reserved name, and a custom command of the same name is not broadcast or expanded.
- `/dwf [list|cancel [runId]|resume <runId>]`: lists, cancels or resumes the dynamic workflow runs of this session (`docs/dynamic-workflow/launch.md` "`/dwf`"). Under `--workflow-mode disabled`, `list`/`cancel` work as usual, and `resume` is refused with the same disabled hint before the server is requested.
- `/goal [pause|resume|clear|replace <objective>|<objective>]`: queries or manages the current session goal; after an active goal is set or resumed, the runtime keeps advancing the goal when idle and not in plan mode. `/target` is a compatibility alias used only to accept input from old clients and old scripts; help, suggestions and new docs must show `/goal`.

All `/goal` write operations must first go through the goal/target compatibility interface exposed by bootstrap/app, and then the runtime writes a compatible `target_changed` session event. The TUI, the Spark app-server and future replay/debug projections consume events and do not parse command return text to judge goal state.

Process-level CLI commands:

- Global `--cwd <path>`: specifies the effective working directory of this CLI command. This directory is used as the session `workingDirectory`, the dotenv lookup start, the skill discovery directory, the directory for the `--continue`/`/resume` most-recent-session query, and the report directory of `doctor`. A relative path must be resolved to an absolute path against the current directory at CLI startup; an empty path, nonexistent path, inaccessible path or non-directory path must return a clear error at the CLI entry boundary, and must not create an app/session or send a model request. The implementation must not call `process.chdir()`, to avoid polluting the Node.js process hosting the TUI, Spark app-server, multiple sessions and background tasks. `--cwd` is a CLI argument override and adds no `ZCODE_*` environment variable; if an environment variable form is added later, its purpose, priority, error behavior and test coverage must be added first.
- Global `--prompt <text>`: a script-friendly single-turn headless entry. When `--mode` is not passed explicitly, the CLI must create the runtime in `yolo` permission mode, so a headless prompt with no interactive broker does not stall in the approval flow on common file-write and command-execution paths; an explicit `--mode build|edit|plan|yolo` still takes precedence over this default. This default belongs only to the `--prompt` entry and does not change the initial mode of the no-argument TUI, `zcode tui`, a Spark app-server session or a standalone `--target`.
- Global `--browser-use=headless`: explicitly enables CLI managed CDP Browser Use for `--prompt`, `--target` and the TUI. At the first backend discovery the CLI starts native headless Chromium, and returns a `type: "cdp"` descriptor only after the CDP handshake completes. This argument does not use `agent-browser` and does not change the browser-use plugin/node_repl model entry; Chromium must not be started when the plugin is disabled. `zcode app-server` using this argument must fail closed, so the Desktop/Web Remote shared-host path does not get a second browser runtime.
- Global `--browser-executable <absolute-path>`: specifies the Chrome/Chromium executable used by `--browser-use=headless`; it cannot be used alone. When omitted it only looks for locally installed browsers and the Playwright cache, and P0 does not download over the network. Path or executability errors must occur before the app/session is created; the implementation uses cross-platform path/fs APIs and argument-array spawn, not via a shell, and does not add `--no-sandbox` by default.
- Global `--browser-state <path>` / `--no-browser-state`: injects a read-only Playwright storage state login for `--browser-use=headless`. With no argument, `~/.spark/cli/browser-state.json` is loaded automatically (when it exists); `--no-browser-state` turns off the default loading; the two are mutually exclusive, and neither can be used without `--browser-use=headless`. A missing file or a validation failure must occur before the app/session is created. The file is re-read each time a session creates a BrowserContext, and login changes during the session are not written back. For the full contract see `docs/browser-use/2026-11-17-cli-browser-state-spec.md`.
- Global `--workflow-mode <disabled|onDemand|alwaysOn>`: decides the dynamic workflow surface of this process's TUI and headless (`--prompt`, `--target`) sessions, with the same semantics as the server-side `dynamicWorkflow.mode` (`docs/dynamic-workflow/launch.md` "The standalone CLI: `--workflow-mode`"). **The default is `disabled`**. The value uses shared `normalizeDynamicWorkflowMode` (exact spelling, leading and trailing whitespace ignored); an invalid value errors at the CLI entry and lists the three values, with exit code 1, and no app/session is created. `app-server`/`agent-server` get their mode from the Host, so passing this argument is a scope error; subcommands that do not create a session, such as `login`, `plugins`, `skills` and `doctor`, also error. The entry folds the mode once into two explicit runtime fields `dynamicWorkflowEnabled = mode !== "disabled"` and `dynamicWorkflowToolsOnDemand = mode === "onDemand"`, written into every app created by this process (including `/new`, `/resume` and fork); the mode is not persisted, and resuming into a different mode switches silently. No new environment variable or config key is added.
- Global `--target <objective>`: for the compatible headless goal scenario, equivalent to running `/goal <objective>` in a headless session; the CLI must reuse the goal semantics of the command center rather than reinventing a target-only control flow. With `--resume` / `--continue` it applies to the restored session; when not specified it applies to a newly created session. `--target` is not combined with `--prompt`; when an explicit slash command form is needed, use `--prompt "/goal ..."`. The implementation must not turn `--target` into an environment variable.
- Global `--target-replace`: the explicit overwrite confirmation switch for `--target`. If the current session already has a goal and `--target-replace` is not given explicitly, the CLI must return a clear error locally, must not silently overwrite the goal, and must not send a model request. `--target-replace` appearing alone must error.
- `zcode skills list`: read-only lists the skills discoverable in the current working directory. It reuses bootstrap's skill discovery interface, does not start the TUI, does not create a session and makes no model request; `zcode skills` is equivalent to `zcode skills list`. Normal output shows name, scope/source, description and path; `--json` outputs structured skills and diagnostics; `--verbose` appends diagnostics after the normal output.
- `zcode commands list`: read-only lists the custom prompt commands discoverable in the current working directory. It reuses bootstrap's custom command discovery interface, does not start the TUI, does not create a session and makes no model request; `zcode commands` is equivalent to `zcode commands list`. Normal output shows `/name`, argument hint, scope/source, description and path; `--json` outputs structured commands and diagnostics; `--verbose` appends diagnostics.
- `zcode login`: logs in with the ZCode/Z.AI CLI OAuth device flow; after browser authorization the sensitive token is written to `~/.spark/v2/credentials.json` shared with the desktop Z Code, and only the non-sensitive provider/model defaults are patched into `~/.spark/cli/config.json`. `--no-browser` only prints the authorization URL, does not open the browser automatically, and still keeps polling.
- `zcode logout`: clears the ZAI login state in the shared credential store; if `oauth:active_provider` is currently `zai`, the active provider is cleared too.
- `zcode doctor`: outputs runtime and packaging assumption checks, and is the only process-level entry for the CLI health check and smoke test.

`zcode hello` is no longer a supported command. The CLI keeps no greeting/smoke-test command without business semantics; scripts, docs and tests must use `zcode doctor` or `zcode --version` to express a health-check intent.

The Spark protocol client carries session/config operations through protocol-native capabilities, so it only broadcasts read-only help and prompt-type commands:

- `help`: corresponds to `/help [command]`; bootstrap directly returns the current Spark app-server command surface and creates no model turn.
- `compact`: corresponds to `/compact [instructions]`.
- `workflow`: corresponds to `/workflow [what the workflow should accomplish]`, `source: "builtin"`, broadcast right after `goal`; when the gray-release gate is closed the whole row is not broadcast, and hand-typing `/workflow` is not expanded either.
- `goal`: corresponds to `/goal [pause|resume|clear|replace <objective>|<objective>]`, with bootstrap reading and writing the session goal locally; when a goal already exists, `/goal <objective>` and `/goal replace <objective>` are both treated as replacement, and state continues to be projected through the compatible `target_changed` / `_meta.zcode.target`; `/target` is only an input-compatible alias and is not broadcast to new clients.
- `skill`: corresponds to `/skill <name> [task]`, rewritten by bootstrap into an explicit `Skill` tool call requirement; on the Spark app-server side, skill discovery is still carried by the protocol-native skill UI, and a bare `/skill` command is not interpreted as a list.

The App's "Plan mode" is a Composer-local list action, and selecting it reuses the standard Plan switch; the protocol directory no longer broadcasts
`/plan [task]`, and the CLI provides no corresponding prompt expansion. `plan` stays a reserved name, so that custom commands cannot take over this entry.
For the App's concrete interaction see [Plan mode shortcut](../../../../../docs/plan-slash-command.md).

Spark app-server `/help` only shows the commands the Spark app-server has broadcast, and must not mix in local-only commands such as `/mode`, `/model`, `/resume` and `/mcp`, so that clients do not see local TUI operations they cannot execute.

`/btw` does not enter the Spark app-server `available_commands_update` for now. Once a Spark app-server client needs a side-result UI, it should request a side answer through the `zcode.dev/session/sideQuestion` extension method, rather than broadcasting `/btw` as an ordinary prompt command or injecting it into the main session.

Command broadcast of the Spark app-server uses the `available_commands_update` session update; do not stuff these commands into the `initialize` or `session/new` response body, and do not let the transport layer understand Spark command semantics.

Command recognition, argument parsing and session switching are in the command layer, and the UI is only responsible for triggering and showing results. If a command palette, custom commands or MCP prompt commands are added later, keep extending the command center and do not stuff concrete command branches into the TUI.

A successfully handled slash command should record the original command text best-effort through the input-history port, for the TUI `Up` history recall; for example recalling `/help` should restore `/help`, rather than losing the local command or restoring the expanded prompt. A history write failure must not affect the command response. A `/login` form containing sensitive arguments such as an API key must not be written to history.

For the design of custom prompt commands see [`custom-commands.md`](./custom-commands.md). This capability is planned as a dynamic command source of the command center: markdown files only define reusable prompt templates, discovery and reading go through an adapter, the TUI/Spark app-server only consume the read-only command surface, and final execution still enters a normal runtime turn. P0 targets compatibility with the common `.claude/commands/*.md` file shape while preferring the Spark-native `.spark/commands` and `.agents/commands`, and brings high-risk capabilities such as `allowed-tools`, `model` and dynamic shell/file expansion into the permission and I/O boundary.

`/help` test coverage:

- The slash command parser recognizes `/help` and `/help model` as known commands.
- When the command center executes `/help` it creates no app, sends no model prompt, and returns the current command surface.
- When a history source is available, the command center records `/help` as `slash_command`, but does not record an API-key login command.
- Non-interactive `zcode --prompt /help` directly outputs the same command surface and creates no runtime.

CLI process identity test coverage:

- The process name constant set by the entry layer is `zcode-cli`, and the normal command name is still `zcode`.
- `zcode doctor --json` outputs `cli.processName = "zcode-cli"` and `runtime.processTitle = "zcode-cli"`.
- Plain `zcode doctor` output includes the current process name, to ease manual diagnosis.
- A real plugin child process already shows `zcode-mcp-<plugin-name>` at module import time; both the Node and desktop bundles verify this behavior, while keeping the constraint that the plugin entry does not evaluate the Agent module.
- When the plugin ID is missing or invalid, `zcode-mcp` is shown; normal commands are not affected by the plugin ID environment variable.

Headless `--prompt` test coverage:

- When `--prompt` has no `--mode`, the permission mode passed to the runtime is `yolo`.
- `--prompt --mode build|edit|plan|yolo` keeps the explicit override and is not rewritten by the headless default.

CLI Browser Use test coverage:

- `--browser-use` only accepts `headless`; `--browser-executable` used alone or with an invalid path fails before app creation.
- prompt/TUI inject the same managed CDP runtime into the current app; session replacement closes the old context and does not leak tabs.
- When the browser-use plugin is disabled the generic node_repl is still usable, but Chromium is not started and no browser broker is injected.
- app-server rejects the headless argument and does not change Desktop/Web Remote shared-host ownership.
- Source resolution, mutual exclusion, default file discovery, pre-startup failure and per-session injection of `--browser-state` / `--no-browser-state`; for the acceptance cases see `docs/browser-use/2026-11-17-cli-browser-state-spec.md` section 9.
- The real Chromium E2E on Linux without `DISPLAY` must go through MCP node_repl, the plugin browser-client, the broker and the port,
  and must not use a mock that calls the adapter directly to pass for the full Browser Use chain.

`--workflow-mode` test coverage (launch.md DWG-14 - DWG-17):

- TUI and `--prompt` write `dynamicWorkflowEnabled: false` by default; `onDemand` / `alwaysOn` write the corresponding two booleans; the TUI's `/new` and `/resume` keep the same pair; an invalid value exits 1 and creates no app.
- `app-server`, `agent-server`, `login` and `skills` exit 1 when given this argument; `--prompt`, `--target` and `tui` accept it.
- Under `disabled` the TUI's `/` suggestions and `/help` do not include `workflow`; `/workflow` gives a local hint and does not call `submitPrompt`; `/dwf list`/`cancel` work as usual, and `/dwf resume` does not call `resumeWorkflowRun`.
- Under `disabled` headless `-p "/workflow ..."` errors and exits 1 and creates no app; with `--workflow-mode alwaysOn` it goes through the normal prompt path as before.

Headless `--target` test coverage:

- When `--target` is used alone it follows the headless `/goal ...` semantics; when it appears together with `--prompt` it errors at the CLI entry boundary.
- `--target-replace` allows overwriting an existing goal; `--target-replace` appearing alone errors.
- `--prompt "/goal ..."` and a standalone `--target ...` both go through the same command center goal semantics; `--prompt "/target ..."` is temporarily kept for compatibility; when headless cannot interactively confirm a replacement it must return a clear error and must not silently discard the selection.

## TUI `/model` Persistence

When `/model <target>` successfully switches the main model, the app/server must synchronously update the current runtime's model ref and the `model` main model selection in the config file, so that the model seen in the TUI does not stay only in memory. The TUI still only calls the command center and does not read or write the config file directly.

In the interactive TUI, when the composer input is `/model` or `/model `, a command-shaped model popup opens above the input box; the popup filters by model id, alias, name and the generated `/model <provider/model>` command text. In the row layout the model name is shown first on the left, and the provider name is shown dimmed and right-aligned on the right. Up/Down moves the highlight, Enter submits the switch through an explicit `/model <provider/model>`, and Tab only completes the highlighted model into the input box. Submitting an empty `/model` and `/model list` keep the plain text list, for copying, troubleshooting and non-popup clients.

The persistence target is chosen by the loaded config sources: the project config containing a model setting is updated first, then the user config containing a model setting. Environment variables, CLI overrides and session injection are only runtime overrides and are not the write-back target of `/model`. When there is no writable config source or the write fails, `/model` returns failure and keeps the current runtime model unchanged.

The config write only patches the main model selection: the string form `model: "provider/model"` stays a string; for the object form `model.main` is replaced, and other fields such as `model.lite`, `provider`, `mcp`, `skills` and `permission` must be kept. The write is done by the config adapter, which owns atomic write and cross-platform path handling, and logs must not output sensitive fields such as API keys and headers.

Test coverage:

- The config adapter can patch the main model under both string and object model shapes and keep other fields.
- bootstrap `setModel()` updates the runtime model only after the config write succeeds.
- TUI `/model` wiring keeps going only through app/server `setModel()` and adds no business state in the TUI layer.

## TUI `/effort` Thinking Depth

`/effort` is a local command-center command and sends no model request. It only acts on the main model's reasoning/thinking provider options of the current session, and writes the successfully selected level into `local_setting(model.reasoningLevel)` as a global preference, for later new sessions to reuse when the current model supports that level. `/variant` is a fully equivalent input alias; help and new docs show `/effort` as the main command.

The selectable levels must come from the reasoning metadata of the current model's catalog/config. When there is no reasoning metadata, reasoning is disabled or the level is empty, the command returns the local hint "The current model does not support effort selection" and creates no normal turn. When the user enters an unsupported level it returns the currently available list and keeps the runtime provider options unchanged.

In the interactive TUI, when `/effort`, `/effort `, `/variant` or `/variant ` is entered, the composer shows and filters the selectable levels with a local candidate popup of the same shape as `/model`; Tab completes the current candidate into an explicit `/effort <level>`, and Enter on submit also resolves to an explicit `/effort <level>`. The TUI only consumes the selectable level list exposed by the app/server, does not parse reasoning metadata directly, and holds no business state. When an empty `/effort`, `/variant`, `/effort list` or `/variant list` is submitted, the command center returns a plain text list, for copying, troubleshooting and non-popup clients.

On a successful switch the app/server must synchronously update the runtime `modelProviderOptions` and return the new `thoughtLevel` projection to the TUI/Spark app-server. When writing the global preference fails, a structured warning is recorded, but the runtime state already switched for the current session stays successful, so that a local preference storage fault does not block the user from continuing.

Test coverage:

- The slash command parser recognizes `/effort` and `/variant` as the same command and keeps `rawName`.
- When `/effort` or `/variant` is entered in the TUI composer a local candidate popup opens, and after Tab/Enter selects a candidate an explicit `/effort <level>` is submitted.
- When the command center executes an empty `/effort` or `/effort list` it returns a plain text list; when it executes `/effort <level>` it only calls app/server `setThoughtLevel()` and sends no model prompt.
- bootstrap `setThoughtLevel()` updates the runtime provider options, returns `thoughtLevel`, and writes the global reasoning level preference on a best-effort basis.
- A later new session without explicit runtime provider options reads the global reasoning level; if the current model does not support that level, it falls back to the model's default reasoning level.

## TUI `/locale` Persistence

`/locale` is a local command-center command and sends no model request. With no argument it shows the current effective locale and the configurable values; with `auto`, `en-US` or `zh-CN` it calls `setLocale()` exposed by the app/server, and on success returns the new effective locale to the TUI. The TUI only consumes the `locale` projection in the returned result and re-selects the copy catalog, does not read or write the config file directly, and holds no business state.

The persistence target is chosen by the config ownership of the UI language: if the current project config explicitly contains `ui.locale`, that project config is updated; otherwise the user config is updated, creating `~/.spark/cli/config.json` when missing. CLI `--locale` is an override of the current process, but after a successful `/locale` in the TUI it can override the locale used when later `/new` and `/resume` create apps in the current process.

The write only patches `ui.locale`, and must keep other fields such as `model`, `provider`, `mcp`, `skills` and `permission`. `auto` is persisted as the requested value, and the effective locale of the current process keeps being resolved by the adapter detection result; when no supported language is detected it is `en-US`. When the write fails a clear error is returned and the current effective locale is kept unchanged.

Test coverage:

- The slash command parser recognizes `/locale` and `/language` as the same command.
- When the command center executes a `/locale` query it creates no model turn.
- When the command center executes `/locale zh-CN` it calls app/server `setLocale()` and returns the `locale` projection for the TUI to switch the copy catalog.
- The config adapter can patch or create `ui.locale` and keep other config fields.
- bootstrap `setLocale()` updates the effective locale only after the config write succeeds.
- CLI TUI wiring makes the later `/new` app use the new locale override after `/locale`.

## TUI `/new` Behavior

`/new` is a session switching command inside the TUI, and `/clear` is a fully equivalent alias. The command center creates, through the `newApp` factory provided by bootstrap/CLI, a new app/runtime with no `sessionId` and no `resume` marker, and sets it as the current active app. The new app immediately gets a new session id; the current persistence implementation still writes the session store at the first turn of that session per the runtime rules. The TUI keeps only calling `submitPrompt`, does not access the session store directly, and does not hold business session state.

The response returned to the TUI must contain the new session id, so the user can copy it into `--resume` or `/resume <sessionId>` after the first turn is persisted. The response should also require the TUI to reset the current session projection, so that the new session panel does not keep showing the old todo, token or background terminal state. When the TUI receives a session reset result that carries no `restoredMessages`, it must clear the current transcript before appending the local command confirmation; a reset result that carries `restoredMessages`, such as `/resume`, replaces the current display with the restored transcript. If the current client does not provide `newApp`, a clear unavailable hint is returned; if creating the app fails, the original error chain is kept so the TUI's existing error display handles it.

Test coverage:

- The slash command parser recognizes `/new` as a known command.
- The slash command parser recognizes `/clear` as an alias of `/new` and keeps the original `rawName` for help and audit display.
- When the command center executes `/new` it does not call the model prompt, does not call the most-recent-session resolution of `/resume`, and returns the new session id.
- When the command center executes `/clear` it reuses the same path as `/new` and returns the same session reset/session id result.
- CLI TUI wiring sends later prompts to the newly created active app after `/new`.
- TUI transcript merging clears old messages when the session resets without `restoredMessages`, so the new session does not keep occupying the old conversation's display space.

## Auth Login Setup

`/login`, `/logout` and the process-level `zcode login` / `zcode logout` share the bootstrap service of [`auth-login.md`](./auth-login.md). OAuth, opening the browser, credential reads and writes, and config patches are all in the adapter/bootstrap layer; core does not read environment variables, make network requests directly, or write config files directly.

When saving a token, the encrypted key-value store `~/.spark/v2/credentials.json` of the desktop Z Code is reused. `~/.spark/cli/config.json` only patches provider/model-related non-sensitive fields and keeps existing configs such as `mcp`, `skills` and `permission`; the new config uses the provider-first shape and does not restore the flat `provider/model/baseURL/apiKey` config of the bak.

Test coverage:

- The slash command parser recognizes `/login` and `/logout` as known commands.
- When the command center executes `/login` and `/logout` it creates no app and sends no model prompt.
- The process-level `zcode login` can output the authorization URL and the logged-in user through the injected bootstrap login service.
- The process-level `zcode logout` can output the cleanup result through the injected bootstrap logout service.
