# Workspace-level Plugin Proposal Comparison

> Status: Superseded proposals, final decision recorded
> Date: 2026-08-17
> Baseline: `origin/staging` at `c707c9576c`

## 1. Final decision

Both the earlier proposal A and proposal B placed Workspace assignment outside the project directory. That shared premise has been overridden by the
product ruling:

```text
Not adopted:
~/.spark/cli/plugins/assignments/workspaces/<hash>.json

Adopted:
<workspace>/.spark/config.json
```

The final plan is not a compromise between the two old proposals. It treats the project configuration file as authoritative and, per the user decision, converges to
the two levels User/Workspace, with Workspace runtime config opened:

```text
Workspace config
  = shared Plugin declaration + options/credentials/secrets

target Host user storage
  = package/cache/user options/credentials/data
```

The full contract is in
[Workspace-level Plugin Architecture](./workspace-level-plugin-architecture.md)。

## 2. Historical proposals

| Proposal | Historical shape | Useful analysis retained | Rejected core |
| --- | --- | --- | --- |
| Proposal A | Host package store + user/workspace assignment store + effective resolver | package and project enablement declarations must be separated; target Host authority; Session freeze | external assignment authority, workspace data, assignment APIs/GC |
| Proposal B | CLI-owned workspace state overlay + shared package/cache | cold resume rebuilds the App; the old `scope=workspace` has no workspace key | external workspace state, ownership overlay, sync/migration design |

The two proposals still provide a valid diagnosis of the current source:

- installed records and the package cache are Host user-level state;
- `scope=workspace` currently has no runtime isolation capability;
- Plugin capabilities are frozen at App construction;
- the authority of a local/remote Plugin runtime is the target Agent Host;
- mobile `/remote` should reuse the shared Host.

But these facts do not require introducing an assignment store.

## 3. Why the project file is authoritative

| Dimension | External assignment file | Project config with open Spark policy |
| --- | --- | --- |
| Team sharing | manually rebuilt by each user | trackable in Git |
| Discoverability | state hidden in hash files under the user directory | explicitly declared inside the repo |
| checkout/branch | stale assignments left behind easily | switches with Git content |
| scope override | needs a custom assignment schema | reuses User/Workspace scope, consistent with Skill/Command |
| Missing-package behavior | assignment easily entangled with inventory | declaration kept, package shown missing |
| Security | avoids the repo but cannot be shared | no Workspace trust/Plugin MCP approval; schema/path validation and output redaction kept |
| Implementation complexity | new persistence/API/GC/migration | extends the existing config loader/merger and sensitive option writing |

The final adopted open activation chain:

```text
repo declaration
      |
      v
installed package check
      |
      v
runtime activation
```

## 4. Adopted configuration

| Concern | Spark |
| --- | --- |
| Workspace project config | `.spark/config.json` |
| Local scope | not adopted; no Local config file |
| Enablement declaration | `plugins.enabledPlugins` |
| Extra Marketplace | `plugins.extraKnownMarketplaces` (User/Host only; Workspace does not support Marketplace) |
| Plugin options | `plugins.options` fully open to User/Workspace, including sensitive values |
| Project Plugin directory | `.spark/plugins` or Workspace `plugins.dirs`, no Workspace trust |
| Plugin MCP | enters the runtime directly like Hook/Skill/Command/Agent, with no separate approval |
| per-user Plugin install/cache | target Host `~/.spark/cli/plugins` |

Adopts the existing Spark config file name, avoiding a dual authority of `.spark/settings.json` vs `.spark/config.json`;
the security policy is relaxed per the Spark product decision.

## 5. Explicitly removed design elements

The following does not enter the implementation:

- `assignments/user.json`；
- `assignments/workspaces/<hash>.json`；
- user direct / workspace direct / override assignment schema；
- workspace assignment revision, CAS, repair, and version gates;
- `plugins/assign`、`plugins/removeAssignment`、`plugins/configureAssignment`；
- assignment ref-count package GC；
- Workspace-scoped Plugin data；
- migrating legacy installed records into assignments;
- implicitly copying local assignment/package after opening a remote workspace.

## 6. Retained constraints

- package/cache/installed inventory belongs to the target Agent Host user;
- Workspace configuration needs no Workspace trust and joins the new App runtime directly after the workspace opens;
- a project declaration does not auto-install when the package is missing;
- Workspace can inject Plugin options, credentials, and secrets, overriding by option key;
- sensitive values may be persisted in plaintext, but UI/log/diagnostic/provider capture must redact them;
- Plugin MCP runs directly like other Plugin components and needs no separate approval;
- V1 has one active version per Plugin ID per Host;
- a resident App does not hot-reload; new Session/cold resume takes effect;
- remote reads project files from the target `workspacePath`, with state association using `workspaceIdentity`;
- each BrowserWindow has only one Local Host, with remote via the `RemoteConnectionRegistry`;
- mobile `/remote` reuses the shared Host.

## 7. Implementation consequence

The main work shifts from "build a new assignment subsystem" to "complete project config scope and sensitive option semantics":

```text
Plugin deep merge
        +
Workspace sensitive option persistence
        +
target Host missing-package UX
        +
startup/catalog common resolver
```

User/Workspace scope, Plugin options deep merge, and sensitive option writing are all incomplete capabilities today and are prerequisites
for the formal delivery; Local scope does not enter the implementation, and neither does Workspace trust enter the Plugin implementation.
