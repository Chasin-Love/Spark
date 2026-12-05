# Skill Integration Plan

## Document positioning

This document is the implementation-level plan for Spark v2's skill integration. It follows the current v2 architecture principles:

- Spec first, then into contracts and implementation.
- core does not read files, scan directories, access the network or read environment variables directly.
- Like MCP, plugin and subagent, a skill must enter the agent runtime through the capability, schema, permission and trace boundaries.
- A skill first serves on-demand loading of professional knowledge for NL -> Code, and in the first version does not take on a remote marketplace, plugin installation and subagent orchestration.

## Design points

Model entry and context:

- The skill entry is the `Skill` tool. At startup the model is given only the list of available skills, and the full body is not stuffed into the system prompt; the model must first call the tool to get the full instructions.
- The skill list has budget control, and a hard truncation of a single description; when over budget, descriptions are truncated, degraded or a warning is issued.
- The `Skill` tool input is the skill name and optional args; the output is the full content and the base directory, helping the model read references/scripts on demand.
- Loaded skills are recorded, to make it easy to restore the skill content after compaction.

Capability domain and permissions:

- A skill is an independent capability domain with explicit models such as `SkillMetadata`, `SkillLoadOutcome`, `SkillRoot`, `SkillPolicy`, `SkillDependencies`.
- A root has a scope: repo, user, system, admin; config rules can enable/disable by name or path.
- Discovery paths cover own directories and compatible directories, and project-local discovery scans upward from the current directory to the worktree root.
- The skill frontmatter can carry runtime-affecting items such as `allowed-tools`, `model`, `effort`, `disable-model-invocation`, `when_to_use`.
- Permission does not look only at "whether reading SKILL.md is safe", but at whether the skill would change behaviors such as the tool whitelist, model, hook and fork execution: only simple skills with safe properties are auto-allowed, other cases go through permission; rules can express allow/deny/ask by skill name pattern.
- The loader uses a filesystem abstraction, and does not expose local I/O to core.

The first version does not do:

- Does not merge skills and slash commands, and only does the `SKILL.md` instruction package.
- A forked skill (`context: fork`) depends on a mature subagent runtime, and the first version only reserves the schema.
- remote / URL skill discovery needs the network, caching, signing/verification and auditing, and does not enter the first phase.
- Does not keep large bodies long-term, preferring a metadata snapshot + reading the body on demand.
- product gating, the env dependency prompt and root alias rendering are Phase 2+; the first version only keeps the fields and diagnostics, and does not implement complete dependency completion.

## Spark design choices

## Current implementation check (2026-05-08)

This round of checking confirms the skill P0 main line has landed, and the later items of this document remain the contract baseline, but the following capabilities should no longer be treated as unimplemented gaps:

- Contracts: `packages/contracts/src/skills/index.ts` has defined `SkillRoot`, `SkillScope`, `SkillMetadata`, `SkillDiagnostic`, `SkillContent`, `SkillLoadOutcome`, `SkillPort` and `SkillConfig`; `packages/contracts/src/tools/skill.ts` has provided the runtime schema and provider JSON schema of the `Skill` tool.
- Adapter loader: `packages/adapters/src/skills/index.ts` has, through the Node adapter, discovered `.spark/skills`, `.agents/skills`, `.claude/skills` and the corresponding user roots from the cwd up to the worktree root, supporting config extra roots, flat YAML frontmatter, unknown-field diagnostics, same-name priority dedup, on-demand body reading and 100KB truncation.
- Core runtime: `packages/core/src/context/sections/skills.ts` has rendered skill metadata as a `meta_user` section, without putting the body in the system prompt; `packages/core/src/tool/handlers/skill.ts` has loaded the body through `SkillPort`, and declared read-only, session side effect, runtime input/output schema, result budget, timeout, cancellation and trace propagation.
- Bootstrap / CLI / Spark app-server: `packages/bootstrap/src/index.ts` has injected `SkillPort` by the feature gate and `skills.*` config; `listSparkSkills()` reuses the same adapter; `zcode skills` / `zcode skills list` support human, `--json` and `--verbose` diagnostics; the bare `/skill` of the TUI/command-center only lists skills read-only, and `/skill <name> [task]` is rewritten into a prompt that must first call the `Skill` tool; the Spark app-server exposes `/skill <skill-name> [task]`, and the bare `/skill` returns usage in the Spark app-server and does not start a model turn.
- Tests: `packages/adapters/tests/skills.test.ts` covers discovery, body loading and duplicate-name priority; `packages/core/tests/skill-tool.test.ts` and `packages/core/tests/context-builder.test.ts` cover metadata injection and the `Skill` tool; `packages/cli/tests/cli.unit.test.ts` covers CLI/TUI `/skill`; `packages/bootstrap/tests/zcode-protocol.test.ts` covers Spark app-server command exposure, disabling and prompt rewrite.

Still not landed, and remaining as later scope:

- The skill diagnostics page of the TUI/debug projection, and the explicit `$skill-name` / `skill://...` mention.
- allow/deny/ask rules by specific skill name or wildcard; the permission declaration of the current `Skill` tool is still tool-level low-risk auto-allow, and is not dynamically escalated to ask based on unsafe frontmatter, remote/plugin source or runtime modifier fields.
- Skill lifecycle events (`SkillRootsResolved` / `SkillLoaded` and so on), the loaded-skill session snapshot, restoring the complete skill body after compact, and a structured observation surface for diagnostics.
- P1/P2 capabilities such as bundled/system/plugin/admin/remote roots, dependency/env prompt, `context: fork`, the `model` / `effort` runtime modifier and `allowed-tools` scoped suggestion.

### Core principle

Spark skills use "two-layer loading":

1. **metadata discovery**: a process-level live skill catalog scans the skill roots, and only lightweight information such as name, description, source, scope, path and policy enters the context. File watching updates the in-memory snapshot, each ordinary input preparation only reads the snapshot, and the listing only appends newly added or changed lines; for the rules see the root `docs/skills-live-catalog.md`.
2. **content load**: after the model explicitly calls the `Skill` tool, the name is resolved against the session snapshot, and only then is the body of the corresponding `SKILL.md` read and injected into the current session.

This satisfies token control, permission visibility, trace traceability and cross-platform I/O consolidation at the same time.

### Layer boundaries

`contracts` adds the skill contract:

- `SkillRoot`
- `SkillScope`
- `SkillMetadata`
- `SkillPolicy`
- `SkillLoadOutcome`
- `SkillDiagnostic`
- `SkillContent`
- `SkillPort`
- `SkillConfig`

`adapters` implements the Node skill loader:

- Scan directories.
- Parse YAML frontmatter.
- Read the body.
- Handle symlinks, permission errors, path normalization, case differences and max bytes.
- Return structured diagnostics.

`core` adds the skill registry / manager:

- Save the skill metadata snapshot of the current session.
- Provide it to the `skills_listing` collector to render the available skill list (ContextBuilder no longer renders it, see the root `docs/skills-live-catalog.md`).
- Register the `Skill` tool contract.
- The `Skill` tool loads the body only through `SkillPort`, and does not read files directly.

`bootstrap` is responsible for assembly:

- Generate the skill roots from config.
- Inject `SkillPort` into the runtime/tool executor.
- Pass the skill feature gate, permission config and context budget to core.

## File format

P0 only requires each skill directory to contain `SKILL.md`:

```text
my-skill/
  SKILL.md
  references/
  scripts/
  assets/
```

`SKILL.md` must have YAML frontmatter:

```markdown
---
name: my-skill
description: When this skill should be used
---

# My Skill

Workflow instructions.
```

P0 frontmatter：

- `name`: required. Recommended `^[a-z0-9]+(-[a-z0-9]+)*$`, length 1-64.
- `description`: required, length 1-1024.
- `when_to_use`: optional, appended to the description budget.
- `license`: optional, metadata only.
- `metadata`: optional, a string map.

P1/P2 reserved fields:

- `allowed-tools`
- `model`
- `effort`
- `context: inline | fork`
- `disable-model-invocation`
- `policy.allow_implicit_invocation`
- `dependencies.tools`
- `interface`

P0 does not error on unknown fields, but writes them to diagnostics, to avoid future fields being silently misused.

## Discovery Roots

P0 default roots:

1. configured extra roots: `skills.roots[]`, ordered first by config order.
2. project native: `<dir>/.spark/skills/*/SKILL.md` from the cwd up level by level to the worktree root.
3. project agent-compatible: `<dir>/.agents/skills/*/SKILL.md` from the cwd up level by level to the worktree root.
4. project Claude-compatible: `<dir>/.claude/skills/*/SKILL.md` from the cwd up level by level to the worktree root.
5. user native：`~/.spark/skills/*/SKILL.md`
6. user agent-compatible：`~/.agents/skills/*/SKILL.md`
7. user Claude-compatible：`~/.claude/skills/*/SKILL.md`

Project discovery uses nearest-first semantics: first check the native / agent-compatible / Claude-compatible roots of the current working directory, then the parent directory, up to the worktree root containing the `.git` marker; if no worktree root can be found, only the project roots of the passed working directory are used, to avoid accidentally scanning into the user directory or the file system root.

Implemented extra roots:

- **bundled skill pack** (`bootstrap/src/app/bundled-skills.ts`): the skill pack built into the CLI
  `apps/spark-cli/packages/bundled-skills/skills/`, entering discovery with `source: "bundled"`, `scope: "system"`,
  injected into the runtime alongside the plugin roots, `zcode skills list` and the protocol skill catalog. It is not a
  plugin: it does not enter the marketplace catalog, has no enable/disable switch, cannot be uninstalled, and does not appear in Settings or the `$` reference panel
  (`skills/referenceCatalog` filters `bundled`). Dev/desktop/Spark Server release packages read it in place next to the entry along the same
  candidate directories as the official plugin (the Server release package stages it at `runtime/packages/bundled-skills`); SEA
  unpacks it once by content hash into `~/.spark/cli/bundled-skills/<hash>/`. Every
  file in the package is a required asset, and when one is missing the whole package is rejected with a warning. The first member is `dynamic-workflows`
  （`docs/dynamic-workflow/authoring.md`）。
- plugin-provided skill roots。

Plugin-provided skill roots are defined by
[`plugin-compat.md`](plugin-compat.md). They use the same `SKILL.md` file
format and enter discovery as `source: "plugin"` roots. Plugin loading does not
inline skill bodies; the existing `Skill` tool remains the only P0 path for
loading full plugin skill content into the model context.

P2 adds:

- remote URL discovery/cache。
- admin/managed policy roots。

Priority:

1. session override / configured extra roots
2. nearest project native
3. nearest project compatible
4. ancestor project native / compatible, by directory from near to far
5. user native
6. user compatible
7. bundled/system
8. admin/managed

For a same-name skill the higher priority item is taken by default, and duplicates enter diagnostics. If a plugin namespace is introduced later, `plugin:skill-name` can be supported.

## Context injection

Current implementation: the list enters the session as a `skills_listing` attachment (not in the system prompt), the first send is the complete list, and afterward only newly added or content-changed lines are appended, with deletions not notified; for the format, fingerprint and persistence see the root `docs/skills-live-catalog.md`. The format below is the initial planned format.

ContextBuilder adds a `Skills` section, placed after the user/project context. The tool description is no longer injected into the system prompt as a
ContextBuilder section, and is provided along with the `tools` array of the model request.

The content contains only metadata, not the body. Initial format:

```text
## Skills

A skill is a set of local instructions stored in SKILL.md. Use the Skill tool to load full instructions only when relevant.

### Available Skills
- my-skill: When this skill should be used (file: /abs/path/to/SKILL.md)

### How To Use Skills
- If the task matches a skill description, call Skill with the skill name before doing the task.
- If the user types `/<skill-name>`, call Skill only when that exact skill appears in the available skills list. Do not guess missing skill names.
- After loading a skill, read only the referenced files you need.
- Resolve relative references from the skill base directory.
```

Budget policy:

- P0: default 1% of the context window or an 8k chars fallback.
- A single description is at most 250 chars.
- When over budget, first truncate descriptions, then degrade to names-only, and record a diagnostic/log.
- P1: introduce a root alias (use a short alias in place of the absolute path of the skill root), reducing the cost of long absolute paths.

## `Skill` Tool

The tool name is `Skill`, consistent with the existing naming style of `Read` / `Write` / `Edit` / `Bash`.

Input:

```json
{
  "name": "my-skill",
  "args": "optional user/model supplied arguments"
}
```

P0 output:

```text
<skill_content name="my-skill">
# Skill: my-skill

...SKILL.md body...

Base directory for this skill: /abs/path/to/my-skill
Relative paths in this skill are relative to this base directory.
</skill_content>
```

Exception: when the dynamic workflow mode is onDemand and the tool surface is not yet activated, the result of loading `dynamic-workflows` has a fixed prompt before `<skill_content>`
telling the model to ask the user to send `/workflow`; for the child runtime (Agent subagent, `/expert` child session) that passage is changed to have it report the limitation to the parent agent (see [Tool Change Chain](tool/00-tool-change-chain.md)
"Workflow tool not activated notice in the Skill result").

Tool metadata:

- `readOnly: true`
- `destructive: false`
- `concurrentSafe: true`
- `sideEffectScope: "session"`, because it changes the current session context.
- `riskLevel: "low"` for safe inline skills。
- `maxOutputBytes` defaults to 100k.
- `timeoutMs` defaults to 30s.

Permission policy:

- P0 implements only inline load.
- A safe skill is auto-allowed: it contains only P0 safe frontmatter fields, and the source is project/user/native/compatible.
- When `allowed-tools`, `model`, `effort`, `context: fork`, `hooks`, `dependencies`, or a remote/plugin source appears, ask by default.
- A skill with an explicit deny does not appear in the available skills, and cannot be loaded through the tool either.
- Permission rules should support `Skill(my-skill)` and wildcards, for example `Skill(internal-*)`.

P1 behavior:

- `allowed-tools` does not directly bypass permission, and serves only as a permission suggestion or a scoped allow rule.
- `model` / `effort` take effect through the runtime context modifier, and an event is recorded.
- `context: fork` and the like are implemented after the subagent runtime is stable.

## Manual Command

P0 adds a slash command:

```text
/skill [<skill-name> [task...]]
```

Semantics:

- A `/skill` with no arguments is read-only discovery, listing the skills discoverable from the current working directory; it does not create an app/session, load a model, submit a prompt, or call the `Skill` tool.
- `<skill-name>` corresponds to the `name` of the `SKILL.md` frontmatter.
- `[task...]` is optional. When present, it means "use this skill to execute this task"; when absent, it means "first load this skill and respond to the current turn based on the skill instructions".
- A command with `<skill-name>` does not read the skill file directly, and does not bypass the `Skill` tool, permission, trace and session persistence.
- The command-center only rewrites the user input into an explicit model instruction: first call the `Skill` tool to load `<skill-name>`, then continue the original task.
- `--prompt "/skill"` and TUI input `/skill` both return the skill list; `--prompt "/skill <name> ..."` and TUI input `/skill <name> ...` are both rewritten into an explicit Skill tool call requirement.

P1 can add an `$skill-name` explicit mention, but P0 uses the slash command first, to avoid confusion with ordinary natural language.

## CLI Discovery Commands

The currently implemented read-only CLI command:

```text
spark skills list
spark skills inspect <name>
```

Semantics:

- `skills list` only does local skill discovery, and does not create a session, load a model, submit a prompt, or call the `Skill` tool.
- The discovery logic must reuse the `SkillPort`/Node skill adapter contract injected by bootstrap; the CLI is only responsible for parsing subcommands, formatting output and the exit code, and does not traverse skill directories directly.
- `zcode skills` without a subcommand is equivalent to `zcode skills list`.
- The ordinary output shows the skill name, scope/source, description and path, making it easy for the user to copy `<skill-name>` for `/skill <name>`.
- `--json` outputs `{ skills, diagnostics, totalDiscovered, cwd }`, where `skills` keeps name, description, whenToUse, scope, source, path, directory, rootPath.
- `--verbose` appends discovery diagnostics after the ordinary output; the default ordinary output prints no warning, to avoid flooding the screen with recoverable diagnostics during normal use.
- `skills inspect <name>` only does local discovery plus reading a single skill body, and does not create a session, load a model, submit a prompt, or call the `Skill` tool.
- `skills inspect <name>` must reuse the `SkillPort`/Node skill adapter contract injected by bootstrap; the CLI is only responsible for parsing subcommands, formatting output and the exit code, and does not read `SKILL.md` directly.
- The ordinary output of `skills inspect <name>` shows name, scope/source, path, directory, description, whenToUse, safe-to-auto-load, size/truncation and the body with the frontmatter removed.
- `skills inspect <name> --json` outputs `{ cwd, skill, diagnostics }`, where `skill` keeps metadata, baseDirectory, content, bytesRead, sizeBytes and truncated.
- `skills inspect <name> --verbose` appends discovery diagnostics after the ordinary output; the default ordinary output prints no warning.
- An unknown `skills` subcommand or a wrong argument count returns non-0 and prints `Usage: zcode skills [list|inspect <name>]`.

Error behavior:

- When the discovery adapter throws, it bubbles up to the CLI boundary, and the CLI outputs `Error: <message>`; `--verbose` can append the stack.
- When `skills inspect <name>` cannot find the skill it returns non-0 and outputs a stable `Skill not found: <name>` error; if the skill feature is disabled by config, it returns non-0 and outputs `Skills are disabled.`.
- A frontmatter/read diagnostic of a single skill does not make the command fail, and is returned per diagnostics.
- When no skill is found it returns 0 and outputs `No skills found.`; in JSON `skills` is an empty array.

## Config

`RuntimeConfig` adds candidate fields:

```text
features.skill
skills.enabled
skills.includeInstructions
skills.metadataBudget
skills.roots
skills.compatibility.claude
skills.compatibility.agents
skills.rules
```

The Skill config declares no environment variable entry. When the skill switch, compatible directories or metadata budget need adjusting, go through the config file, a CLI/session override or a higher-level runtime config contract.

Adding a new `ZCODE_` environment variable must first complete a spec, clarifying the purpose, priority, error behavior and test coverage, to avoid spreading temporary implementation details into a long-term config surface.

Config merging still follows the system/user/project/session/env/cli priority, and core does not read environment variables.

## Events and Observability

New or reused event semantics:

- `SkillRootsResolved`
- `SkillDiscovered`
- `SkillDiscoveryWarning`
- `SkillLoadRequested`
- `SkillLoaded`
- `SkillLoadFailed`

Every event must carry traceId/sessionId/turnId. Logs by default do not record the complete skill body, only name, scope, source, path hash, size, truncated, durationMs.

It needs to be exposed in context diagnostics:

- total skill count
- included skill count
- omitted skill count
- truncated description count
- duplicate names
- parse/read errors
- disabled skills

## Security and cross-platform constraints

- All path resolution uses the `path` / `url` / `fs` adapters, and separators are not handwritten.
- `SkillPort` accepts only an absolute path already normalized by the adapter or a stable skill id.
- The `Skill` tool is forbidden to read files outside the skill directory.
- references/scripts are not executed automatically. If the model wants to run a script, it must explicitly go through `Bash`/`ExecutionPort` and permission.
- symlinks need canonical identity dedup; the path display can keep the user-readable path.
- On Windows, case, backslashes, path length and permission errors must be handled.
- When a large body exceeds `maxOutputBytes`, a truncated summary and a diagnostic are returned, and later it goes into artifact/storage.

## Phased plan

### Phase 0: Spec and test skeleton

Status: completed. This document, the contract boundary and the CLI/core/adapter test skeleton already exist.

- Add this document.
- Design test sample fixtures for the skill contract.
- Clarify the P0/P1/P2 field boundary.

Acceptance:

- The document covers the design points and trade-off conclusions.
- Follow-up implementation tasks can be split by contract.

### Phase 1：Contracts

Status: completed for P0. `packages/contracts/src/skills/index.ts` and `packages/contracts/src/tools/skill.ts` have provided the shared types, runtime schema, provider JSON schema and diagnostics/error codes; finer-grained policy / dependency fields remain as later extensions.

- Add the skill schema/type in `packages/contracts/src/skills`.
- Add the minimal skills config to `RuntimeConfig`.
- Add skill diagnostics/error codes.

Acceptance:

- The `contracts` types can be referenced separately by core/adapters/bootstrap.
- The schema covers invalid frontmatter, duplicate, disabled, too large.

### Phase 2：Adapter Loader

Status: completed for P0. The Node loader already supports native/compatible project and user roots, extra roots, project discovery from the cwd up to the worktree root, frontmatter diagnostics, duplicate-name priority, body truncation and pre-cancel checks; symlink canonical dedup, remote/cache and plugin roots are not yet implemented.

- Implement the Node loader in `packages/adapters/src/skills`.
- Support the P0 roots and frontmatter.
- Support max bytes, canonical path and diagnostics.

Acceptance:

- Adapter unit tests cover project/user/compat roots, duplicate name, no permission, symlink and invalid YAML.
- No core dependency is introduced.

### Phase 3: Core Context and Registry

Status: completed for P0. The built-in registry has registered the `Skill` tool, and allows omitting that tool when there is no `SkillPort`; the session-level loaded-skill snapshot and compact recovery are still not implemented. ContextBuilder once rendered the available skills as an independent `meta_user` section; now the list is rendered only by the `skills_listing` collector, and ContextBuilder only decides the skill guidance text by the catalog at session start.

- core adds `SkillRegistry` / `SkillManager`.
- The `skills_listing` collector renders the Skills list.
- context diagnostics record budget and truncation.

Acceptance:

- A fake skill snapshot can be rendered into the system prompt.
- Going over budget does not lose all the skill names.
- core still does not import Node I/O.

### Phase 4：`Skill` Tool

Status: completed for P0 inline load. The Tool handler has read the body through `SkillPort` and returned `<skill_content>`, declared the output schema, result budget, timeout, cancellation and trace propagation; dynamic approval by skill name/policy, the unsafe frontmatter ask, runtime modifier and fork context are not yet implemented.

- Register the `Skill` tool.
- The tool loads the body through `SkillPort`.
- The tool result is injected into the message history.
- The permission service supports the skill pattern.

Acceptance:

- After a fake model calls `Skill`, the model can see the skill body in the next round.
- Under a deny rule the skill does not appear in the available skills, and a direct call also fails.
- Unsafe frontmatter goes to ask, and a safe inline skill is auto-allowed.

### Phase 5：CLI/TUI

Status: partially completed. `zcode skills` / `zcode skills list`, `zcode skills inspect <name>`, `--json`, `--verbose` diagnostics, the TUI/command-center bare `/skill` list, the `/skill <name> [task]` prompt rewrite, and the Spark app-server `/skill <name> [task]` are implemented. The TUI/debug diagnostics projection is not yet implemented.

- `zcode skills list`: implemented, read-only discovery, does not start a model/session.
- `zcode skills inspect <name>`: implemented, read-only discovery plus body reading, does not start a model/session, and the CLI does not read `SKILL.md` directly.
- The TUI/debug projection shows skill discovery diagnostics.

Acceptance:

- The CLI output supports `--json`.
- Errors contain a traceId or a diagnostic code.

### Phase 6：Advanced

- root alias rendering.
- explicit mention: `$skill-name` and `skill://.../SKILL.md`.
- bundled/system skills。
- plugin skill roots。
- skill dependency/env prompt。
- forked skill。
- remote URL discovery/cache。

## Recommended commit split

1. `docs: add skill integration plan`
2. `refactor(contracts): add skill contracts`
3. `feat(adapters): add node skill loader`
4. `feat(core): render available skills in context`
5. `feat(tool): add Skill tool`
6. `feat(permission): support skill permission rules`
7. `feat(cli): add skills commands`
8. `test: add skill boundary coverage`

## Not doing for now

- Remote skill download is not implemented in P0.
- No execution of skill scripts in P0.
- No automatic modification of the tool allowlist in P0.
- No forked skill implementation in P0.
- No merging of skills and slash commands in P0.
