# Skill `agent_step` telemetry

## Goals

While keeping the existing `agent_step` counting, timing, and tool-attribution semantics, identify which
skill a `Skill` tool call actually loads, and which plugin/source it comes from.

This change adds no skill description step and does not write the SKILL.md body or description into the high-frequency
`agent_step` events.

## Fields

Only add, as needed, to the existing `agent_step.event_extra_detail` of `tool_name=Skill` steps:

| Field                  | Description                                                   | Source                                                                      |
| ---------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `skill_name`           | the skill name of every Skill step, regardless of plugin source | only the resolved `SkillContent.metadata.name`; `unknown` when unresolved or validation fails |
| `skill_qualified_name` | normalized skill name, e.g. `document-skills:pptx`            | `SkillContent.metadata.qualifiedName`                                       |
| `skill_plugin_id`      | full plugin id, e.g. `document-skills@spark-plugins-official` | `LoadedPlugin.id`                                                           |
| `skill_source`         | the existing `SkillSource` enum values                        | `SkillContent.metadata.source`                                              |

`skill_name` is always filled in `tool_name=Skill` steps, but only accepts names from resolved metadata.
It does not read `input.skill/name` from scheduling or the compatibility stream; failures, rejections, stops before loading, and old events lacking
a resolved name all get `unknown`, with no fallback even when the request string looks like a legal name.

A name is 1-64 ASCII letters, digits, underscores, or hyphens, starting with a letter or digit; no trimming, no truncation.
Path separators, colons, whitespace, newlines, URLs, emails, non-ASCII characters, and overlong values are replaced wholesale with `unknown`.
The existing telemetry credential-cleaning rules are reused; a name recognized as a credential is likewise replaced wholesale, keeping no fragments.
Format validation does not prove arbitrary text safe, so the real resolution source and format validation must both hold.

The same pure function serves the CLI terminal-state fact, the UI compatibility metadata/step, and the final `/report` cleaning; the V4 schema
validates the name constraints. The old scheduling fact's skillName is not treated as resolved metadata; a name is accepted only at a terminal state with a source,
avoiding reintroducing a request-param fallback when mixed with an old CLI. Business Skill input and loading rules are unchanged.
The other three plugin fields stay optional with their existing semantics; never guess the source from the name. Old data is not backfilled.

## Data chain

```text
ToolCallScheduled(Skill, request name not extracted)
        |
        v
SkillPort.loadSkill() -- resolved SkillMetadata --> ToolCallResult / ToolCallError
        |
        v
tool.lifecycle fact
        |
        v
existing agent_step finalization
```

Skill metadata propagates as telemetry-only data of the session event and never enters model-visible
tool result content or error bodies. If the Skill finished resolving but a later serialize/post_hook stage fails,
the metadata is kept through `ToolCallError` into the final failed `agent_step`.
Scheduling facts carry no name, and terminal states only accept resolved, constraint-passing metadata; the name is saved by the existing step owner,
with no new cache or queue. Desktop continuous and mobile replayable follow the same fact fields and their own delivery boundaries.

## Boundaries and invariants

- Steps with `tool_name !== "Skill"` must not contain any `skill_*` field.
- Bash/MCP steps produced by document, CUA, BUA, and similar flows do not inherit Skill metadata.
- If a CUA/BUA flow itself calls `Skill`, only that `Skill` step gets the fields.
- No step is added, so `agent_step_cnt`, `loop_index`, duration, and token semantics stay unchanged.
- Official bundled plugins are currently exposed through the plugin root, so `skill_source` still reports `plugin`,
  and `skill_plugin_id` uses the real marketplace id; do not change it to `bundled` on your own.

## Compatibility

Old session events and Skill calls whose metadata cannot be resolved still close out under the original `tool_name=Skill` logic;
the new protocol fields are optional, and new clients stay compatible with old events. The new fields are reported by the matching CLI/App, and historical instrumentation is not backfilled.

## Acceptance

- The `forge`, `agents`, `bundled`, `remote`, and `plugin` sources all report resolved `skill_name` values that follow the telemetry rules, with non-compliant names as `unknown`.
- A plugin-qualified request name becomes the raw skill name after successful resolution, with the original plugin fields unchanged.
- Pre-resolution failures, rejections, and stops are all `unknown`, keeping no request name.
- Compatible with old `input.name`, terminal-state-only arrival, and old metadata; a missing resolved name is `unknown`, and non-Skill tools carry no `skill_name`.
- Paths, URLs, newlines, mock credentials, and 65/5000-character names must not enter the fact or the final `/report` request body;
  cover failure, rejection, stop, and HTTP retry, while normally resolved plain/plugin names still count.
- The App <-> CLI strict schema accepts the optional `skillName`; existing step counts, states, and tokens are unchanged.
