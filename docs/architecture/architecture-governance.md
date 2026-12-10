# Shared Architecture Gate and AI Governance

## Goals

Architecture rules are a repo-wide shared capability, not owned by any single business refactor. All code changes pass through the same chain:

```text
code changes → policy resolution → dependency graph and change closure → rule checks and ratchet → reading packs and reports
```

Rules only apply to modules with `managed: true` (`managedOnly`); existing modules stay unmanaged and are not bound by structural rules. The guarantee that "new code must follow these constraints" comes from `unmanaged-new-file`: source files that are new relative to the comparison baseline and first committed later than `global.newFilesEnforcedSince` must land inside a managed module, otherwise they block; untracked files are always treated as new. The effective date keeps long-lived branches from being retroactively flagged, and avoids branches writing legacy entries into the shared baseline and conflicting. Legacy violations enter the deterministic baseline; new violations block, and the baseline can only be updated via explicit commands and PR review.

### Legacy Admission for a Specified Upstream

`build:desktop:app` sets `GIT_DEPTH: "0"` at job level, letting the Runner fetch full history before the architecture check. A shallow clone truncates the ancestor chain, so already-merged admission commits would be misjudged as unmerged. The setting applies only to this job and does not change other jobs' fetch depth; the checker still strictly verifies commit ancestry.

When merging an upstream that contains newer source but has not yet enabled new-file governance, the policy can register the upstream `commit`, the full SHA of the pre-merge `previousHead` and the acceptance `reason` in `global.acceptedUpstreamCommits`. Both commits must exist locally and already be ancestors of HEAD; the pre-commit check also allows ancestors of Git's current `MERGE_HEAD`, so a `--no-commit` merge can be validated before committing. A branch name, abbreviated SHA, missing object or a commit not part of the current merge all fail the check, with no automatic fetch or policy update. Admission only covers paths that exist upstream and did not exist before the merge; it does not extend modifications of pre-existing files into exemptions.

Classification applies only to `unmanaged-new-file`: a candidate file must already be tracked, exist at the same path in the specified commit, and have Git content and file mode in both index and working tree identical to that commit, to be admitted as upstream legacy. Modified, renamed, added and untracked files still require a managed module. Edits after merge conflicts also count as modifications; author, commit message, path prefix or date never substitute for content verification.

```text
Real push / CI change scope → new-file candidates
  → verify the pinned upstream commit is indeed merged
  → same path, index and working tree all identical to upstream: exempt only new-module registration
  → remaining candidates: apply the new-module registration rule
Full change scope → original structure, dependency, cycle, type and test checks
```

Admission does not change the push/CI comparison baseline, does not change the changed closure, writes no violations into `.architecture-baseline.json`, and does not exempt other rules in managed modules; the original effective dates are unchanged. When re-merging an already-registered pinned upstream, paths previously introduced by some admission commit can match the verbatim content of any registered upstream; they must still satisfy index, working tree and mode all being identical. Later local edits require module registration again, even if the path is no longer new relative to the push base. Acceptance covers verbatim merge, repeated merge updates, conflict modifications, index/working-tree mismatch, renames, untracked files, subsequent modifications, invalid commits, and other rules still blocking.

This round's own adaptations after the merge are closed out by responsibility: project menu, drag preview and project connection display go to `project-sidebar`; workflow save and project-ownership binding go to `project-workflow`; the device connection wizard goes to `remote-connection-flow`, keeping the single hook controller and its closure rather than splitting state by line count, and keeping the requestId/entry epoch and late-result discard rules. Storage startup adaptation goes to Host Worker and `project-storage`, the sub-session facts fix to `task-facts`, and CLI subagent config parsing to an independent pure config module. Only implementation boundaries and import locations change, not product flows, migration SQL or attachment semantics; existing behavior cases keep verifying these public entries.

## Normative Sources

- The root `architecture-policy.yaml` is the org-level policy: module paths, layers, allowed edges, global thresholds and exceptions.
- A module's `module.ts` is the local dependency declaration: `id`, `requires`, `provides` and public entries.
- The actual import graph is generated from source and cannot be hand-maintained.
- The feature graph only describes product capabilities and impact surface; it does not carry architecture-gate duties.

Policy files and module manifests must validate each other (rule `manifest-policy-mismatch`); modules not covered by policy or unknown dependencies in module manifests are forbidden.

Import edges are built from Node and TypeScript's real resolution: relative paths, `package.json`'s `imports` (`#src/*`), `tsconfig.json`'s `paths` (`@/*`), workspace package names plus `exports` (conditional exports and `dist/` targets mapped back to `src/`). The 2026-09 review found the first version resolved only relative paths, built no edges for cross-package dependencies, and left module-dependency / deep-import / cycle / layer-direction blind to `@spark/*` imports; fixed, with regression tests.

Config reading uses TypeScript's JSONC parser, supporting block comments, end-of-line comments and trailing commas, and preserving globs inside strings.
Comments must not be stripped with regex: `@/*`, `#src/*` and later `src/**/*.ts` or script arguments like `cache-*/**`
would be misjudged as comments, making a whole package or path mapping disappear. Regression requires both aliases to trigger real layer-direction violations.

## Rules

The rule engine checks layer direction, module dependency declarations, public entries, circular dependencies, UI/Domain implementation boundaries, module-required files, file and contract sizes, public method counts and lint disables. The owner field ships with report output; state-write authorization hooks into the same rule interface once the concrete state module completes its manifest declaration. Rule numbers and fix suggestions are maintained centrally in `scripts/architecture`; AGENTS.md only provides the entry.

## Commands and Execution

```text
pnpm architecture:check
pnpm architecture:check --changed
pnpm architecture:report
pnpm architecture:baseline:update
pnpm architecture:context <module-id>
pnpm architecture:adopt <module-id> --root <dir> [--layer domain|app|adapters|ui] [--owner <group>]
```

The `--changed` comparison baseline is chosen in order: `--base <sha>` or `SPARK_PRE_PUSH_BASE` > CI merge-request variables (`CI_MERGE_REQUEST_DIFF_BASE_SHA` etc.) > the remote sha from pre-push stdin > `@{upstream}` > the default-branch merge-base (maintained by `scripts/architecture/default-branch.mjs`, `origin/staging` preferred) > `HEAD`. The report's second line prints the baseline actually used. The 2026-09 review found the first version used only `git diff HEAD`, so CI clean checkouts and pre-push showed an empty diff and the gate effectively only checked cycles; fixed.

`architecture:adopt` registers a directory as a managed module: it derives `requires` from real imports, generates the missing four-file skeleton (`module.ts`, `contract.ts`, `contract.example.ts`, `CONTRACT.md`), no longer requires or generates App unit tests, and registers in the policy file preserving comments. It exists to make "registering a module" cheaper than "bypassing the rules".

Local and CI use the same checker. `--changed` resolves the full dependency graph but blocks only on this change and its necessary impact closure; global policy, circular dependencies and baseline growth are always checked. CI must not auto-refresh the baseline; `baseline:update -- --changed` only replaces entries inside the change closure and never drops records outside it. File paths in violations and the baseline are posix paths relative to the repo root, stable across machines. The checker's own regression test is `pnpm test:architecture`, wired into `verify:pre-push` and CI's lint task.

### Git File Enumeration and CI Cache

The 2026-09-10 macOS packaging job failed at the file-enumeration stage: the Runner-kept `.electron-builder-cache` was not ignored by Git, and `git ls-files --others --exclude-standard` output exceeded `execFile`'s default buffer. The fix lives in the existing change-collection entry of `scripts/architecture/index.mjs`, without changing business modules, policy or baseline.

- The root `.electron-builder-cache/`, `.electron-cache/`, `.pnpm-store/` and `.npm-cache/` are CI persistent caches; add them to `.gitignore`; keep CI's cache paths and cleanup exclusions rather than solving the problem by deleting caches each time.
- Tracked files still compare against `HEAD`; untracked files still follow Git ignore. Both commands use NUL-separated streaming output, avoiding the fixed `maxBuffer` limit, and never trim path whitespace or break non-ASCII filenames.
- The collection entry merges and dedupes filenames; when a Git process fails the check is refused, never treating failure or partial output as an empty change. No new caches, versions or background processes; CI comparison-baseline semantics unchanged.

```text
Git diff / untracked-file enumeration
  -> stream-parse NUL-separated paths
  -> merge and dedupe after both processes succeed
  -> existing architecture check
Any Git failure -> check failure
```

Verification uses temporary Git repos covering over 1 MiB of untracked and tracked changes, cache ignores, special paths and Git-failure propagation. Only dev / CI checks are affected; no product UI, runtime or persistent-data migration.

## Agent Workflow

The [architecture-governance skill](../../.agents/skills/architecture-governance/SKILL.md) applies to code changes; pure-doc tasks skip it. Before modifying code, identify the expected modules and check the current baseline, then re-check after; for cross-module, state-ownership or unclear-contract changes, generate an `architecture:context` reading pack, while local changes with clear contracts only read the relevant contracts, specs and tests. Spec, verification scope and completion conditions uniformly follow the [root AGENTS.md](../../AGENTS.md) and are not redefined here.

The reading pack is generated from code and policy, containing the target module's `module.ts`, `contract.ts`, examples, a short CONTRACT.md, direct dependency contracts, owner and allowed edges, without copying the full implementation.

## Rollout Order

First establish policy, dependency graph, baseline and report mode; then enable high-confidence structural rules; then validate contract, module manifest and reading pack with Project/Session as the full template; finally expand to workspace identity, identity, model, automation, plugins/MCP and other domains. Never duplicate a gate for a single domain.

## Explicit Boundaries

Do not introduce an unproven generic IoC/Event Center, do not maintain a second hand-maintained OWNERS dependency graph, do not let the feature graph double as policy, and do not do a one-shot repo-wide migration. Layer code volume does not need balancing; acceptance focuses on whether decision points, boundaries, races and reading scope converge.

## Todo103 Integration Boundary

The policy module directories must include the current refactor's split-out `packages/provider/src` and `packages/provider-node/src`, so the checker can find sources and generate the corresponding reading packs. Keep the same unmanaged registration as this round's other legacy modules; do not expand the merge into a repo-wide contract/manifest migration, and do not auto-refresh the baseline. Zero violations under the current `managedOnly: true` only means the enabled rules report no errors; it does not prove all legacy cross-domain dependencies pass mechanical checks; the Provider/Selection intersection still gets a manual bidirectional re-review.

CLI standalone lint also treats legacy `max-lines` by verbatim files of the specified upstream: after running each package's original oxlint arguments, it admits only those diagnostics whose path, content and mode in the pinned commit all match the index and working tree. Other lint rules still block; files modified on this branch, new files, and missing/unmerged upstream commits get no admission. The admission list is generated from Git each time; no per-file line-count baseline is maintained, and no disables are written into source.

CLI's `lint` entry enumerates the oxlint commands declared in packages/tools, keeping each package's cwd, arguments and config. Non-oxlint commands or unparseable output fail loudly; new packages must not be silently skipped. Results report both admitted legacy line-count diagnostics and still-blocking errors.

The overlong CLI session storage, migration, gateway and startup assembly keep their original implementations, not split into method fragments sharing all internal state. Protocol-agnostic model context and resident lease go to the session-execution public entry, removing V4's reverse dependency on the old protocol directory; the original runtime and records remain the state owners.

### Line-Count Rule (2026-10-10 Ruling)

The default limit for ordinary source is raised from 400 to 800 lines. Module registration, dependency direction, public entries, circular dependencies and contract checks stay strict; files must not be split into fragments sharing all internal state just to satisfy the line-count metric.

CLI files that already exist and exceed 800 lines in this integration, and the existing remote-connection hook moved into a module, are registered by exact path in the root `.oxlintrc.json` as line-count warnings, keeping the diagnostics but allowing commits. Other files over 800 lines still error, and other lint rules are not downgraded. Verbatim-file line-count legacy from the specified upstream is still admitted via pinned-commit content verification; directory-level exemptions are not accepted.

The remote-connection hook's original line-count disable becomes an exact-path warning; the architecture gate only registers that file's line-count exception, while module dependencies and other rules still run.
