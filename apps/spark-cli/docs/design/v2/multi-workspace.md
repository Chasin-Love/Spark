# Multi-Workspace / `--add-dir` Design Draft v2

> Historical draft: the 2026-09 virtual project refactor did not adopt the multi-workspace model of this doc. The current scheme is that the Host resolves project roots and passes only the directory list (`additionalDirectories`) through the protocol; the CLI is not aware of projects, and the additional directories are consumed only by skills / commands / subagents and the writable scope; see section 4.3 of `docs/superpowers/specs/2026-09-09-virtual-project-design.md`. The text below is kept as a historical record only.

## Goals

Add an explicit multi-workspace capability to the Spark CLI, so one session can face one primary workspace and multiple extra workspaces at the same time.

The first goal is not "allow access to more paths", because the current implementation never strictly blocked paths outside the workspace at the core path layer; the first goal is to make multi-workspace a first-class state:

- Have a clear session/runtime/permission/context contract.
- Have stable CLI/TUI/Spark app-server entries.
- Have a persistable, recoverable, auditable workspace scope.
- Later sandbox, resume, skills, AGENTS.md and MCP can be hooked up step by step, instead of continuing to scatter the semantics in `cwd` special cases.

## Semantic choices

`--add-dir` has two possible semantics:

- Narrow semantics: "extra writable root directories". The CLI resolves the directory to an absolute path against `cwd` and merges it into the writable roots of the sandbox / permission profile; when the current effective permission does not support extending writable roots it directly errors or warns, and does not pretend to take effect. Few intrusion points, but it is not responsible for the instruction, skills, plugin and session grouping of the extra directory.
- Wide semantics: "add the directory to the current workspace scope". The directory is merged into both the tool permission context and the sandbox allowWrite, takes part in loading instructions, rules, skills and plugin settings, and interactive mode supports `/add-dir`, distinguishing session-only from persisting to local settings. The semantics are complete, but deeply coupled with trust / permission / sandbox / context, and to users it feels more like "adding another repo to the current workbench".

## Recommendation for Spark

Do not build the wide semantics all at once, and do not stop at the narrow semantics. A phased approach is recommended:

- Design the state model for the wide semantics: make "workspace roots" explicit session/runtime state.
- Start the rollout narrow: first connect the CLI, runtime, session, permission and context contracts, then gradually hook up skills, AGENTS.md, sandbox and resume.

Core judgments:

1. Today Spark has only a single first-class `workingDirectory`.
2. Today `workspaceRoot` is just a single-value alias in the tool context.
3. Today permission rules only record `allow/deny/ask`, with no dedicated contract for "extra workspace root directories".
4. Today the path policy and tests explicitly allow paths outside the workspace, so adding an `--add-dir` now without first doing the state modeling would have weak value, and would also mislead users into thinking it is a permission boundary.

So the first step should be to introduce `WorkspaceScope` first, rather than piling up flags first.

## Target semantics

It is recommended to define multi-workspace as:

- A session always has one `primaryRoot`.
- A session can have zero to many `additionalRoots`.
- A session always has one current `workingDirectory`, which must fall inside some root.
- File tools, grep/glob, bash `cwd`, skills, instructions and resume policy all read the same `WorkspaceScope`.

It is recommended not to define "multi-workspace" as "multiple session cwds active at the same time". The active cwd stays single-valued, to avoid pushing up the complexity of tool execution, context display and session recovery all at once.

## Non-goals

The first phase does not do:

- Auto-discover sibling repos.
- Maintain multiple active cwds at the same time like an IDE.
- Automatically pour the full git state of all extra directories into the prompt.
- A full workspace-level trust UI.
- Hard filesystem deny based on workspace roots, unless the execution/fs adapter is also hooked up in step.

## Recommended data model

Add a set of contracts:

```ts
type WorkspaceRootRole = "primary" | "additional";

interface WorkspaceRoot {
  path: string; // canonical absolute path
  role: WorkspaceRootRole;
  label?: string; // basename by default
}

interface WorkspaceScope {
  workspaceId: WorkspaceId;
  primaryRoot: string;
  additionalRoots: string[];
  allRoots: string[];
}
```

Recommended constraints:

- `primaryRoot` must be the stable semantic source of `allRoots[0]`, but the array order is not required to be externally visible.
- `allRoots` must be canonicalized, deduped, and have subdirectories contained in an existing root removed.
- `workingDirectory` must satisfy "located inside some root".
- `workspaceId` is generated by a stable hash of `primaryRoot + sorted(additionalRoots)`.

## Persistence recommendation

Do not change the SQLite schema in the first step.

The repo already has:

- `session.workspace_id`
- `local_setting(scope, scope_id, namespace, key, value, ...)`

So the recommendation is:

- The session continues to write `directory`, but starts filling `workspaceID`.
- Put the workspace roots metadata in `local_setting`:
  - `scope = "workspace"`
  - `scope_id = workspaceId`
  - `namespace = "workspace"`
  - `key = "roots"`

value shape：

```json
{
  "version": 1,
  "primaryRoot": "/abs/project-a",
  "additionalRoots": ["/abs/project-b"]
}
```

Benefits:

- It can run without a new migration.
- The existing `workspace_id` column finally has a real use.
- If a workspace title, recent root or trusted roots are added later, they can keep using the same storage entry.

## CLI / TUI / Spark app-server entry

### CLI

The first phase adds `--add-dir <path>`, repeatable.

Behavior:

- A relative path is resolved to an absolute path against the primary working directory resolved from CLI `--cwd`.
- At startup a `WorkspaceScope` is built and injected into the runtime.
- Invalid directories, duplicate directories and directories covered by an existing root give a stable warning or error.

### TUI

Do not build `/add-dir` at the start; it is recommended to build directly:

- `/workspace`
- `/workspace add <path>`
- `/workspace remove <path>`
- `/workspace list`

Reasons:

- There will later also be actions such as active root, display, resume and trust.
- `/add-dir` looks too much like a one-time path allowlist, which is bad for long-term evolution.

If compatible migration is wanted, `/add-dir` can later be made an alias to `/workspace add`.

### Spark app-server

For Spark app-server session/new, it is later recommended to allow the client to pass `cwd` and `additionalDirectories`.

But the first phase can connect only the local CLI/TUI, and the Spark app-server keeps a single workspace for now.

## Core / Contracts change recommendations

### 1. Runtime config

`AgentRuntimeConfig` should no longer express the workspace by `workingDirectory` alone. It is recommended to add:

```ts
interface WorkspaceRuntimeConfig {
  primaryRoot: string;
  additionalRoots: string[];
}
```

and keep:

- `workingDirectory`

as the current active directory, not the only workspace definition.

### 2. ToolExecutionContext

Currently there is only:

- `workingDirectory`
- `workspaceRoot`

It is recommended to evolve it into:

```ts
workingDirectory: string;
primaryWorkspaceRoot: string;
workspaceRoots: string[];
workspaceRoot: string; // compatibility field, temporarily equal to primaryWorkspaceRoot
```

This allows a phased migration of tool handlers, avoiding changing all tools at once.

### 3. ContextSourcePort

Currently `ContextSourceRequest` has only a single `workingDirectory`.

It is recommended to add:

```ts
workspaceRoots?: string[];
primaryRoot?: string;
```

and extend the context snapshot so instruction / project context can be resolved per root.

### 4. ExecutionSandboxPolicy

The current execution sandbox contract cannot express extra roots. It is recommended to add:

```ts
workspaceRoots?: string[];
writableRoots?: string[];
```

Even if the first-phase Node adapter does not strongly enforce yet, the contract must be filled in first, otherwise the later execution adapter can only keep consuming implicit global state.

### 5. Permission contract

Do not stuff extra directories into the existing `PermissionRuleset.allow/deny/ask`.

It is recommended to add a separate workspace update contract, for example:

```ts
type PermissionUpdate =
  | {
      type: "addRules";
      behavior: "allow" | "deny" | "ask";
      rules: PermissionRuleValue[];
    }
  | {
      type: "addWorkspaceRoots";
      roots: string[];
      destination: "session" | "workspace";
    }
  | {
      type: "removeWorkspaceRoots";
      roots: string[];
      destination: "session" | "workspace";
    };
```

This way TUI approval and a future `/workspace add --remember` can go through the same update chain.

## Context / AGENTS.md / Skills

### Recommended policy

First phase:

- `EnvInfo` still shows only the environment corresponding to the current `workingDirectory`.
- `AGENTS.md` / `CLAUDE.md` continue to read the active cwd upward chain first.
- Extra roots are loaded only as "additional workspace instructions", loading the top-level instruction file of each root, with a separate budget.

Second phase:

- skills discovery adds the `.spark/skills`, `.agents/skills`, `.claude/skills` of each additional root to the root list.
- project context can generate a summary per root, but do not stuff the full package scripts / git status of every root into the prompt.

### Why it is not recommended to hook up all dynamic context directly in the first phase

Because Spark's current context builder, skills adapter, resume and permission are all still single-workspace abstractions. Hooking additional roots into all dynamic context at once would enlarge the prompt size, cache misses and recovery complexity.

## Resume / Session grouping

Currently `--continue` and the session list basically match `directory` exactly.

It is recommended to do it in two steps:

### Phase 1

- Session persistence starts writing `workspaceID`.
- `--continue` behavior stays compatible with the primary directory first.

### Phase 2

- If the current cwd falls in some workspace roots, `/continue` and the session list can look up by `workspaceID` or "cwd belongs to workspace roots".
- When an old session has no `workspaceID`, fall back to the current directory logic.

## Key reminders about the existing implementation

### 1. The current `--add-dir` cannot be used to claim a security boundary

The current core path policy and tests explicitly allow paths outside the workspace; Bash `cwd` is also allowed to jump out of the root.
So before the execution/fs adapter really consumes `workspaceRoots`:

- `--add-dir` is mainly workspace membership semantics.
- It is not filesystem enforcement semantics.

### 2. Separate project permission and workspace membership first

Project permission is currently "tool rules", not "workspace topology".

If roots are stuffed into `PermissionRuleset`:

- It would mix `allow/deny/ask` rules with workspace topology.
- Session resume, list and UI display also could not get clean workspace metadata.

## Phased implementation

### Phase 0: Spec and contracts

- Add this spec.
- Make the `WorkspaceScope` / `WorkspaceRoot` contracts explicit.
- Make the incremental fields of `ExecutionSandboxPolicy`, `ToolExecutionContext` and `ContextSourceRequest` explicit.
- Make explicit that persistence goes through `workspace_id + local_setting(scope=workspace)`.

### Phase 1: Minimum usable multi-workspace

- The CLI supports `--add-dir`.
- bootstrap builds the `WorkspaceScope`.
- runtime/tool executor/context source can get `workspaceRoots`.
- Session persistence writes `workspaceID` and the workspace roots metadata.
- The TUI can at least show the current workspace roots.

### Phase 2: Workspace-aware context

- Budgeted loading of AGENTS.md / CLAUDE.md of extra roots is hooked up.
- skill discovery supports additional roots.
- session list / continue supports workspace grouping.

### Phase 3: Workspace-aware permission and sandbox

- PermissionUpdate supports add/remove workspace roots.
- `/workspace add/remove` connects session-only and remember.
- The execution adapter / sandbox adapter starts really consuming `workspaceRoots` / `writableRoots`.

### Phase 4: Deep-water capabilities

- Spark app-server multi-workspace injection.
- workspace-level trust / remember policy。
- Active root switching.
- Workspace-level MCP / plugin / memory policy.

## Test checklist

The first phase should add at least these tests:

- CLI `--add-dir` can be passed repeatedly, and paths are normalized correctly against `--cwd`.
- Subdirectories, duplicate directories and directories covered by a parent directory are deduped.
- runtime/tool context can see `workspaceRoots`.
- On first persistence the session writes `workspaceID`, and the workspace roots metadata can be read back.
- When an old session has no `workspaceID` it does not affect resume.
- When no additional roots are passed, the context source behaves exactly as it does today.

To be added in later phases:

- `/workspace add/remove/list`
- skill roots stacking
- AGENTS.md multi-root loading
- execution sandbox roots enforcement
- resuming the same workspace session from an additional root cwd

## Recommended rollout order

If starting right away, the order I suggest is:

1. contracts first add the `WorkspaceScope` related types.
2. bootstrap/runtime/session persistence connect the workspace metadata.
3. CLI `--add-dir` is hooked up.
4. context / skills / TUI are hooked up one by one afterward.
5. Only at the end build the strongly constrained sandbox.

## Conclusion

For Spark, `--add-dir` should not be just "a few more writable roots", otherwise the benefit is too small; nor is it suitable to make it "system-wide deeply coupled workspace trust" in the first cut.

The most suitable path is:

- First make `WorkspaceScope` first-class state.
- Then let `--add-dir` be one explicit entry to this state.
- Then wire things up gradually in the order session/persistence/context/skills/permission/sandbox.

This gets a usable multi-workspace capability as soon as possible, without breaking the current single-`cwd` assumption all in one change.
