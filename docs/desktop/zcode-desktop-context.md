# Spark Desktop Context

## Status

- This document is the current feature spec for how Spark Desktop output presentation constraints enter the Agent context. The constraints are sent with the environment announcement, not in the system prompt.
- The Desktop context is still responsible for asking the Agent to output `::code-comment{...}`; the Renderer's parsing, cards and Review jump are specified separately in
  [Assistant Code Comment Cards](../ui/assistant-code-comment-cards.md), and are controlled by a staged-rollout capability that is off by default.
- The existing wording about terminal display in Identity stays unchanged in this phase.

## Feature summary

| Field     | Conclusion                                                                                    |
| -------- | --------------------------------------------------------------------------------------- |
| Change layer | presentation, runtime config                                                            |
| User entry | Spark Desktop local workspace, Desktop-attached SSH/WSL/Docker workspace                 |
| Evaluation entry | `zcode --surface desktop --prompt <text>`                                               |
| Authoritative state | derived by Services from trusted host facts and frozen at Agent startup: `presentationSurface`            |
| Default   | `terminal`                                                                              |
| Not involved   | UI directive parsing, protocol schema, telemetry, provider `sourceTitle`, V4 delivery/recovery |

## Context Section contract

The Desktop surface uses a separate `buildDesktopContextSection()`, and follows the metadata below:

```text
name: ZCode Desktop Context
source: desktop_context
injectionTarget: meta_user
cacheHint: dynamic
```

`desktop_context` is announced by the runtime just like `env_info`: the builder keeps the section only as a switch and for usage statistics,
and does not put it into system or generate a meta user attachment. The body is sent by the environment announcement, see the next section for the rules.

`### Interactive views` and the session visualization directory are injected only when the official visualize plugin is effectively enabled and the host provides an output directory.
It directly reuses the plugin resolution result from App assembly; after the plugin is disabled or uninstalled, the whole Gen UI description is not injected, and no "unavailable" substitute text is injected either.
Files & URLs and Inline Code Comments stay unchanged. See `docs/specs/gen-ui-output-directory.md`.

This change controls only the newly added model context, and does not modify skills, rendering, the sandbox or the state return of existing widgets.
Enabling and disabling follow the runtime assembly timing of the plugin: a new or reassembled session reads the current config, no hot switch while running is added, and history prompts are not cleaned up.

```text
已有插件配置 → App 装配后的有效启用态 → 是否保留 Gen UI 输出根目录
                                      → 环境公告是否带目录与 Interactive views
```

Body when enabled and a directory exists:

```text
# Spark Desktop Context

### Interactive views
- This Desktop host supports Gen UI: …
- Widget modelContent may accompany a user input in <untrusted_gen_ui_state>. …

### Files & URLs
- Return local web URLs as Markdown links (e.g., [label](http://127.0.0.1:8080)).
- File should be an absolute path or include the workspace folder segment so it can be resolved relative to the workspace.
- Unless otherwise specified, return local file references as Markdown links (e.g., [name.md](/absolute/path/to/name.md)).

### Inline Code Comments
- Use the ::code-comment{...} directive when you need to attach feedback directly to specific code lines.
- Emit one directive per inline comment; emit none when there are no actionable inline comments.
- Required attributes: title (short label), body (one-paragraph explanation), file (path to the file).
- Optional attributes: start, end (1-based line numbers), priority (0-3).
- file should be an absolute path or include the workspace folder segment so it can be resolved relative to the workspace.
- Keep line ranges tight; end defaults to start.
- Example: ::code-comment{title="[P2] Off-by-one" body="Loop iterates past the end when length is 0." file="/path/to/foo.ts" start=10 end=11 priority=2}
```

## Position in the environment announcement

```text
system        CLI Prefix / Agent Identity / Dynamic Behavior / Session Guidance / …   ← 不含 Desktop 段
首条 user     # Environment
              You have been invoked in the following environment:
               - …
               - Visualization directory for this session: <path>   ← 有 Gen UI 目录时
               - …
              （空行）
              # Spark Desktop Context                                  ← 仅 zcode_desktop
              …
```

Reason: the presentation surface and the server-side staged rollout are process-level facts, while the Gen UI directory varies with the session; system is frozen by the prompt snapshot until compaction,
and the snapshot compares only the model. If the Desktop section stayed in system, then when the rollout flips between two launches, or a session is restored on terminal,
the snapshot would still send the old Desktop section. Once it is in the environment announcement, a change is appended as an environment update, and the prefix already sent is unchanged:

| Desktop form in the last announcement    | Current form       | Appended content                                                                                         |
| ---------------------------- | -------------- | ------------------------------------------------------------------------------------------------ |
| None (including old metadata without this field) | with / without Gen UI | the whole Spark Desktop Context (current wording; Interactive views omitted without Gen UI)                       |
| with Gen UI / without Gen UI        | the other one         | the whole Spark Desktop Context (current wording; Interactive views omitted without Gen UI)                       |
| with Gen UI / without Gen UI        | none             | `The ZCode Desktop Context above no longer applies: this session is not shown in ZCode Desktop.` |

When only the Desktop section changes, the update is just this text, without the `# Environment update` heading; when environment entries change at the same time,
the text goes after the entries, separated by one blank line. When only the Gen UI directory changes (fork) the form is unchanged, and only the directory line is appended.
When restoring a session that was once enabled, the existing environment delta can still send a directory revocation (`none`) once, and does not inject the Gen UI usage description again.

`customSystemPrompt` replaces the default system prompt system, so the Desktop context is not injected; workflow sub-agents and
subagents do not get it injected either. Their environment announcements carry no Desktop section.

## Surface and startup chain

Internal type:

```ts
type PresentationSurface = "terminal" | "zcode_desktop";
```

A real Desktop does not require the caller to splice CLI arguments explicitly. Services derive the presentation surface from existing host facts, and then
`ZCodeAgentProcessManager` appends the CLI arguments uniformly; CLI evaluation still uses the public argument entry:

```text
Desktop Local Host
  └─ agentTelemetry.runtimeSurface=desktop_local_host ─────┐
                                                           ├─> Services 内部推导 desktop
Desktop-attached Remote Host                               │            |
  └─ serviceAuthorityMode=desktop-attached-remote ─────────┘            v
                                                    app-server --stdio --surface desktop
                                                                       |
spark --surface desktop --prompt ... -> CLI 参数解析 ──────────────────+
                                                                       |
                                                                       v
                                                    presentationSurface=zcode_desktop
                                                                       |
                                                                       v
                                              AgentRuntimeConfig -> ContextBuilderConfig
```

The integration evidence for a remote Desktop Host must run through the following assembly chain, and cannot assert the authority parser or the surface helper separately only:

```text
remote connect command
  -> SPARK_SERVICE_AUTHORITY_MODE=desktop-attached-remote
  -> entry-stdio bootstrap
  -> createLocalServices(serviceAuthorityMode)
  -> SparkAgentProcessManager command resolver context
  -> app-server --stdio --surface desktop
  -> protocol runtime presentationSurface=zcode_desktop
```

A plain `zcode --prompt`, the TUI, the HTTP server or a manual `zcode app-server --stdio` keeps `terminal` by default.
`--surface` is allowed only for `--prompt`, `--target`, `app-server` and `agent-server`; the supported values are
`terminal`、`desktop`。

`--surface desktop` only simulates the output presentation capability, and does not modify:

- provider `sourceTitle`; the headless CLI is still `cli`, and Protocol/Desktop is still `electron`.
- telemetry `runtimeSurface`。
- The delivery/recovery semantics of Desktop `desktop-continuous` and phone `web-remote-replayable`.

## Multi-end and remote boundary

A Desktop local workspace is identified through the existing `agentTelemetry.runtimeSurface=desktop_local_host`,
and a Desktop-attached SSH/WSL/Docker workspace is identified through the existing
`serviceAuthorityMode=desktop-attached-remote`; both use `zcode_desktop`. The caller no longer passes a separate
surface config, so that the display policy does not spread into the Desktop Host and remote server assembly layers.

The phone `/remote` does not start another Agent, and attaches to the existing Host/CLI of the desktop window; it sees the text generated by the same Agent,
but still uses `web-remote-replayable`. Both the Desktop Root and the phone external relay, token/WebSocket workspace
bridge Roots explicitly enable the rollout capability, and the Renderer deterministically projects the body and the code-comment cards from the same raw row text;
the ordinary Web Server entry stays off by default and keeps showing the raw directive. This UI projection does not change the continuous/replayable
delivery boundary, and adds no field to the session snapshot.

This config does not enter the Spark Protocol request and does not take part in the workspace identity. A remote workspace still uses
`workspaceIdentity?.trim() || workspacePath` for isolation, and `workspacePath` is used only as the Agent cwd.

## Desktop SP server-side staged rollout

Desktop Main requests `/api/v1/client/configs` on the side at startup, and when a Host is created later it triggers an expiry refresh under a 1 hour TTL,
reading the following config:

```json
{
  "data": {
    "configs": {
      "desktopContextPrompt": {
        "enabled": true,
        "config_version": "desktop-sp-v1"
      }
    }
  }
}
```

Only a successful response whose `code` is absent or `0` enters the config ruling: when a config is delivered, `enabled` must be a boolean; when
`desktopContextPrompt` is not delivered it is treated as `{enabled:false}` and overrides the old enabled snapshot. Main passes the ruling snapshot of this time to the Local Host through
`SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED=1|0`, and along the existing Remote runtime env allowlist
to the Desktop-attached remote Host; the Host does not request the server and does not re-bucket. When this environment variable is not provided, the historical
Host assembly semantics are kept, so that the CLI, the ordinary HTTP server and existing tests keep running.

A successful result is cached inside the Desktop Main process for 1 hour, and in-flight requests at the same moment are merged. A single request waits at most 3 seconds:

```text
Main ready
   |
   +-- request config (旁路，不阻塞首个 Host)
   |       |
   |       +-- success + valid --> cache {enabled, config_version}
   |       |
   |       +-- error/invalid/timeout (>3s)
   |                    |
   |                    +-- 有历史成功 --> 复用上一份快照
   |                    +-- 无历史成功 --> {enabled:false}
   |
   +-- Host spawn --> 读取当时快照 --> 注入/不注入 Desktop Context
```

A network failure, an abnormal response or a timeout never blocks client startup. A successful snapshot is reused only within the current Desktop Main lifetime;
a newly started Host reads the latest snapshot, and an Agent that has already started does not switch the presentation surface dynamically while running.

## Acceptance cases

| Case    | Setup                                                  | Action                              | Assertions                                               |
| ------- | ------------------------------------------------------ | ----------------------------------- | -------------------------------------------------------- |
| DCTX-01 | Default/terminal ContextBuilder                           | Build context                        | Does not contain `desktop_context`                                 |
| DCTX-02 | `zcode_desktop` ContextBuilder                         | Build context                        | The section appears exactly once, the metadata is accurate, and neither system nor the attachments contain the body    |
| DCTX-03 | `zcode_desktop` + custom system prompt                 | Build context                        | Does not contain `desktop_context`                                 |
| DCTX-04 | subagent runtime                                       | Build context                        | Does not contain `desktop_context`                                 |
| DCTX-05 | `--surface desktop --prompt`                           | Create App                            | runtime config is `zcode_desktop`, `sourceTitle` unchanged    |
| DCTX-06 | `app-server --stdio --surface desktop`                 | Start protocol runner                | Every session App injects `zcode_desktop`                    |
| DCTX-07 | local Desktop runtime fact / attached remote authority | Create Services and resolve the Agent command  | Arguments contain `--surface desktop`                             |
| DCTX-08 | Ordinary HTTP server/manual stdio, no Desktop host facts     | Create Services and resolve the Agent command  | Desktop surface is not added automatically                               |
| DCTX-09 | Illegal value/unsupported command                                      | CLI argument validation                        | Returns a clear error, App is not started                                 |
| DCTX-10 | `entry-stdio` receives `desktop-attached-remote`           | Resolve the Agent command through real Services assembly | authority, resolver surface and command arguments all stay Desktop      |
| DCTX-11 | `zcode_desktop` runtime, first round and cold recovery                  | Send request                            | The full environment block carries the Desktop section; form changes are appended per the table above, system unchanged |

## Impact brief

| Rank           | Relationship                                           | Conclusion                                      |
| -------------- | ---------------------------------------------- | ----------------------------------------- |
| must-inspect   | CLI parser -> Runtime config -> ContextBuilder | The only main injection chain of the Desktop section            |
| must-inspect   | Host facts -> Services -> Agent process args   | Reuses trusted host facts to derive the Desktop surface      |
| conditional    | Phone remote -> shared Host/CLI                 | Inherits the same prompt, but does not change replayable delivery |
| invariant-only | `sourceTitle` / telemetry                      | Does not change with CLI evaluation arguments                     |
| invariant-only | custom prompt / subagent                       | Desktop default section not injected               |
| evidence-only  | Core/CLI/Bootstrap/Services/Server integration tests    | Covers local and remote host assembly, with no UI E2E added     |

The current codegraph tool is unavailable in the environment, and the impact scope was checked against the feature graph, current fact documents, direct callers in the source and existing tests.
