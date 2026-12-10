# Agent Tool Call Renderer

`packages/ui` adds a dedicated `AgentToolCallBlock` for sub-agent delegation tools.

Current conventions:

- The identity icon uniformly reuses `WorkflowAgentFace`: the conversation row, the run list and the sub-session tab use the same agent type and configured color; with no configuration, the same name-hash color is used. The input box and the run summary's aggregate entry use a neutral avatar of the same style and do not stand for any instance.
- When the conversation summary has no real name yet and no configured color, use a `foreground-subtle` neutral gray avatar and a `foreground` body-color title; the generic localized copy "子智能体" (SubAgent) does not take part in name hashing. With a real name, keep coloring by name, and an explicit configured color still wins. Acceptance covers Chinese and English, desktop/mobile widths, light/dark themes, and the three cases of no identity, real name and explicit configured color.
- When the name and the summary are the same, show it only once; in the waiting state, replace the summary position where the second name would be with "等待中 / Pending" and remove the trailing status text, ending with "子智能体 等待中" or "SubAgent Pending". When other states have no standalone description, omit the repeated summary. Real descriptions and sub-tool activity summaries still show normally; the state and the details entry do not change.
- While the Agent summary is running, show only the animated avatar and no in-progress text; after completion, keep the original avatar and eyes at the row start and overlay a static circular check badge at the lower-left corner; the badge uses a success-color background, a check in the matching foreground color and a background-color stroke, without changing the avatar footprint; the badge keeps overlapping outward at the lower-left. The history collapsed-content container uses 4px left/right padding and 4px bottom padding, offset by the matching negative margins to cancel layout shift, reserving drawing room for the badge and keeping the overflow-hidden the height animation needs; the main conversation, mobile and shared read-only history stay consistent, with no completion text or repeated check at the end; failure pairs a cross with text, stopped pairs a square with text, and waiting keeps its text; the running state keeps the avatar animation. The identity color does not change with state. The state comes from the existing parent Agent display state; completion is not inferred from child tools, animations or local timers.
- The run list and Progress share a 14px icon column and 8px spacing, with title left edges aligned; the avatar is vertically centered in the title's first-line 20px line height, and the duration aligns left with the title.
- The sub-session tab and the input-box count entry fix the avatar at 14px, overriding the avatar's default 20px minimum size; other positions keep their original sizing behavior.
- On narrow screens, compress the description first and show an ellipsis to reserve room for the state; the tab avatar only expresses identity, and running state is not inferred from whether the tab is open.
- Acceptance: with two Agents of the same type, one running and one completed, they are distinguishable without hovering; failure and stopped must not show as completed; on desktop/mobile, in light/dark themes and with reduced motion, the row-start avatar and the completion check stay distinguishable. The configured color is consistent across the conversation, the run list and the tab, and the aggregate entry uses a neutral avatar.

- The summary row shows `agentName + primaryText + status`; sub-agents are no longer numbered
- A v4 Agent/Task row is always a single-line summary; it no longer expands the Prompt, output, activity or sub-tools
- When a row gets `rootSessionId + parentSessionId + childSessionId` and an open callback, the summary row is the details action: clicking or pressing Enter/Space opens a right-side read-only tab on desktop/regular Web, and opens the existing right-side drawer on mobile `/remote`
- Before the child has been projected or if it failed to start, the summary stays static and unclickable; once the child target arrives it only switches to clickable and does not open the details automatically
- `agentName` prefers the paired `subagentRow.subagentType`, `output.agentType`, `input.subagent_type` / `input.agent_type` and other real agent names; it does not use the protocol implementation name `Agent`
- `subagent_type` uses three-state display: show it immediately once an explicit type is resolved; leave it blank while `raw.inputPreviewComplete !== true` and the authoritative type has not arrived; only when the input preview is clearly complete and the type is still omitted, show the real default `general-purpose`
- `primaryText` skips implementation names such as `Agent` / `Task` / `spawn_agent`, preferring the nickname, title, description or agent type
- foreground/background only affects the runtime lifecycle, not the details entry
- The child tool lifecycle may still be mirrored to the parent runtime with `source: "subagent"` for compatibility consumers and diagnostics, but the parent V4 ProductProjection must not materialize these mirrors into `ToolCallRow`; otherwise the child's Read/Bash would be drawn as the main agent's own tool calls. The child session topic keeps materializing the full tool history, and desktop `desktop-continuous` and mobile `web-remote-replayable` use the same isolation rule
- The parent session keeps only the Agent/Task summary, subagent run state, background work and blocking interactions with `origin.kind: "subagent"`; waiting on a foreground child is still the main turn's real running state and does not rely on a child tool row to stay alive
- The child's current `snapshot.control.lastError` is shown in the read-only details; no new parent-row inline fallback, timeline row or persisted field is added
- `Task` is a Claude Code historical compatibility alias and uses the same renderer as `Agent`; Workflow is outside this rule
- Do not reuse `Explore` semantics, and do not use the generic `ToolCallBody`

Match conditions:

- `raw._meta.claudeCode.toolName === "Agent"`
- `raw._meta.zcode.toolName === "Agent"`
- `raw._meta.zcode.toolName === "spawn_agent"` / `raw.name === "spawn_agent"` / `kind === "spawn_agent"` (Codex)
- `kind === "think"` and `title === "Agent"` (GLM/Spark Agent)
- or `kind === "think"` and `input.subagent_type` exists

## Streaming type display boundary

`inputText` is incremental JSON. A half-received JSON does not yet contain `subagent_type`, which is not equivalent to the model omitting the field;
otherwise the first `tool_input_start` frame would briefly show `general-purpose` and then jump when the real type arrives.

```text
tool_input_start / row.inputText increments
                 |
                 v
       +----------------------+
       | known type already?   |
       +----------------------+
          | yes            | no
          v                v
      show real type   inputPreviewComplete === true ?
                         | yes               | no
                         v                   v
                 show general-purpose     leave blank

subagentRow.subagentType arrives --------------------> show that authoritative type
```

This keeps the Agent tool's runtime semantics of "default to `general-purpose` when the complete input omits `subagent_type`",
and only delays the UI fallback; do not guess whether a field will still arrive by scanning a half-received JSON whitelist.
