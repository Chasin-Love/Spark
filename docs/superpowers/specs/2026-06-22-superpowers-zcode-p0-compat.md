# Superpowers Spark P0 compatibility spec

## Background

Spark already supports built-in plugins, Claude/Codex manifest discovery, plugin hooks, the Skill tool, and the Agent subagent tool, but Superpowers still has two classes of P0 compatibility gaps:

- Superpowers docs and tests invoke skills as `superpowers:<skill>`, while the Spark agent runtime only matches the bare `skill.name` exactly, so names like `superpowers:test-driven-development` cannot load.
- The Superpowers `SessionStart` bootstrap injects `using-superpowers`, but its skill docs come from the Claude Code ecosystem and directly reference Claude Code tool names like `Task`; Spark cannot translate tool names just by appending text to the Superpowers hook and must provide structural compatibility at the tool-registration and hook-matcher layers.

The goal is, without modifying the user's external Claude plugin cache, to bring built-in Superpowers and full Superpowers in `.claude-plugin` form at least to: after enabling, skills load as `superpowers:*`, the bootstrap takes effect, and the `Task` subagent dispatch mentioned in Claude Code plugin docs executes directly on the Spark tool surface.

## Skill alias rules

When a skill root comes from `source: "plugin"`, the Spark agent runtime must derive the plugin name from the manifest at the plugin root and generate an optional fully qualified alias for each skill:

```text
<plugin manifest name>:<skill frontmatter name>
```

For example, `skills/test-driven-development/SKILL.md` in the Superpowers plugin:

- The bare name stays `test-driven-development`, preserving existing compatibility.
- The qualified name is `superpowers:test-driven-development`, exposed to the model as the recommended invocation name.

The manifest search order stays compatible with plugin discovery:

1. `.zcode-plugin/plugin.json`
2. `.claude-plugin/plugin.json`
3. `.codex-plugin/plugin.json`
4. `.cursor-plugin/plugin.json`

The search walks a bounded distance upward from the skill root into parent directories, covering the standard `plugin/skills/<skill>/SKILL.md` and custom skills subdirectories. When the manifest cannot be read or lacks a valid `name`, skill loading is not blocked; only the qualified alias is not generated.

Skill loading must accept both the bare name and the qualified name. The skill context list should show the qualified name first and note that the bare name still loads, so the model does not call a nonexistent bare/prefixed hybrid name after reading Superpowers docs.

## Subagent skill filtering

If a custom subagent profile declares a `skills` whitelist, the filtering logic must recognize both the bare name and the qualified name. Otherwise, when a profile writes an exact `superpowers:*` skill name, the parent runtime can load it while the child runtime gets rejected by the whitelist.

## Claude Code Tool Compatibility

Spark must not require users to rewrite skill docs or `hooks/session-start` inside external Claude plugins. The compatibility layer lives in two places: tool registration and hook matchers:

- `Task` is registered as the Claude Code compatible tool name, delegating underneath to Spark's existing `Agent` subagent handler. `Task` and `Agent` share the same input/output schema, permission capabilities, result budget, and background-task resume semantics.
- When the runtime has no subagent port configured, neither `Agent` nor `Task` may be exposed; when a child agent runtime forbids recursive subagents, both `Agent` and `Task` must be filtered out.
- tool hook stdin still records the tool name that actually ran, so no false tool names appear in traces; hook matchers additionally accept compatibility aliases. An `Agent` call should match matcher `Task`, and a `Task` call should match matcher `Agent`.
- If `ApplyPatch` is re-enabled, hook matchers may accept Claude Code style `Write` / `Edit` matchers, but the actual toolName must not change.

Therefore the Superpowers `SessionStart` hook output is only responsible for injecting its own `using-superpowers` context; Spark no longer appends Superpowers-specific tool-mapping text. Other `.claude-plugin`s can reuse the same compatibility layer.

The full boundary of subagent compatibility is in `docs/subagent-compatibility.md`.

## SessionStart bootstrap verification

With Superpowers enabled, the `SessionStart` hook, when matched on `startup|clear|compact`, should:

- Execute the plugin hook via `CLAUDE_PLUGIN_ROOT` / `SPARK_PLUGIN_ROOT`.
- Parse `hookSpecificOutput.additionalContext`, top-level `additionalContext`, or Cursor-style `additional_context`.
- Inject `using-superpowers` into the current turn's `hook_context` system reminder.

`resume` is outside Superpowers' default matcher unless a plugin manifest declares the corresponding matcher in the future.

## Verification requirements

- A plugin skill root can derive the `superpowers:*` alias from `.claude-plugin/plugin.json`.
- `Skill(skill="superpowers:test-driven-development")` loads the corresponding skill.
- The skills context displays `superpowers:*`.
- The subagent skill whitelist recognizes qualified aliases.
- The `Task` tool can dispatch Spark subagents as a Claude Code compatible alias.
- `Task` and `Agent` hook matcher aliases interoperate, while hook input keeps the actual toolName.
- Superpowers `SessionStart` additional context no longer appends Superpowers-specific Spark tool mapping.
- `pnpm typecheck`
- `pnpm lint`
