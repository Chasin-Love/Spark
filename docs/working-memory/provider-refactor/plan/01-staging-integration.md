# Phase A: latest staging integration plan

> Status: completed
>
> Last updated: 2026-08-25
>
> Inputs: Provider Refactor `4e8064f8d5`, `origin/staging` `8a7eca86aa`

## 1. Goal

Merge the latest staging into Provider Refactor, forming the single integration baseline shared by later automation gates, real-artifact verification and final closeout.

This phase only does staging semantic integration and its direct regression fixes; it does not expand the Provider target design, does not start Phase B's CI gate building early, and does not enter real-account or production-artifact verification.

## 2. Pre-integration facts

- Provider Refactor currently has 172 unique commits relative to the latest staging, and staging has 88 unique commits.
- The current workspace is on a detached HEAD; local `provider-refactor-m2` is held by another worktree. This phase does not move or overwrite the other worktree's branch reference.
- The pre-integration virtual merge is known to have two text conflicts:
  - `packages/services/src/spark-agent/forgeAgentService.ts`
  - `packages/ui/src/v4/SessionPane.tsx`
- The other protocol, auth, Session, Trajectory, Telemetry and UI files modified on both sides need semantic review even if they auto-merge.

## 3. Invariants

After the merge, these must still hold:

1. Host to Worker syncs only Account Provider Config; full Local Provider Registry sync is not restored.
2. Provider/Model static facts come only from Spark Built-in Config, Account Provider Config, Personal Provider Config, Built-in Model Config Rules and Personal Model Config Rules.
3. Core executes models only through ModelFactory/Model; Model Connection Port, ModelRef, the AI SDK execution Registry and the Runtime capability map are not restored.
4. Production code must not infer reasoning, input/output formats or other static model capabilities from a concrete modelId or Provider type.
5. staging's product behavior, protocol evolution and telemetry should be kept, but not at the cost of restoring retired Provider dependencies.
6. The existing message boundaries of Desktop continuous and Web Remote replayable do not change because of this merge.

## 4. Known-conflict handling

### 4.1 `forgeAgentService.ts`

The correct result combines both sides' effective semantics:

```text
staging cold-open timing / telemetry
                 |
                 v
conversation subscribe
                 |
                 v
ensureAccountProviderConfigSynced
                 |
                 v
Worker uses its own Built-in + Personal and the synced Account Config
```

- Keep staging's newly added cold-open timing and telemetry.
- Keep Provider Refactor's `ensureAccountProviderConfigSynced`.
- Do not restore `ensureLocalProviderRegistrySynced` from staging's old baseline.

### 4.2 `SessionPane.tsx`

- Adopt staging's newly added Platform/open telemetry behavior.
- Keep Provider Refactor's result of deleting `modelProviderService`.
- The UI does not re-acquire ownership of Provider Registry or Model runtime facts.

## 5. Auto-merged file review

For files modified on both sides without text conflicts, review by domain:

- Protocol: whether strict schema, field direction and local/remote callers are consistent.
- Auth: whether Account Access and request-time credential injection stay a single chain.
- Transcript/Session: whether cold resume, hydration and history recovery keep the existing timing.
- Trajectory/Usage: keep attributing by the actually executed Model, without reading back the mutable Session default selection.
- UI: staging's new interactions must not restore the old Provider Service, old DTOs or a second model state.
- Feature Graph: deleted model abstractions must not be re-registered as current production facts.

## 6. Execution and verification order

```text
fetch latest staging
        |
        v
merge --no-ff origin/staging
        |
        v
resolve text conflicts + review auto-merged files
        |
        v
run conflict-related targeted tests first
        |
        v
old-symbol / hardcode / Config dual-track scan
        |
        v
typecheck + lint + affected tests
        |
        v
record results and finish the merge commit
```

If the merge introduces a real behavior regression, first add a test that reproduces the problem, then change production code.

## 7. Conditions for pausing to discuss

Pause implementation and request a ruling when any of the following occurs:

- staging's new behavior requires restoring full Provider Registry cross-process sync.
- staging introduces a new model static-fact source, remote model config or concrete-model hardcode.
- The merge requires changing the Account, Personal, Built-in overlay order or responsibilities.
- staging's protocol changes cannot hold at the same time as the existing Active Model, request-time Access or model-selection identity contracts.
- A fix needs to expand into Remote Provisioning, the ordinary Queue or the model-selection lifecycle.

Ordinary code conflicts, test adaptation and compatibility fixes that do not change the existing design do not constitute a manual ruling point.

## 8. Completion criteria

- The latest staging has formed a clear merge commit.
- The two known conflicts are resolved with the combined semantics of this plan.
- Auto-merged overlapping files have completed semantic review.
- Old Provider/Model abstractions, capability projections and concrete-model hardcode stay at zero.
- Conflict-related tests, typecheck, lint and affected tests pass.
- The phase execution results, items still belonging to Phase B/C/D, and any pre-existing baseline failures are recorded.

## 9. Implementation result

On 2026-08-25, `origin/staging` `8a7eca86aa` was merged into Provider Refactor. The actual text conflicts matched the pre-review, only:

- `packages/services/src/spark-agent/forgeAgentService.ts`
- `packages/ui/src/v4/SessionPane.tsx`

`forgeAgentService` kept staging's session open timing, while replacing its old full Provider Registry sync with the Account Provider Config ordered barrier, the only sync allowed across the Host/Worker boundary. `SessionPane` kept staging's Platform/session-open telemetry, while not restoring the retired `modelProviderService`.

Auto-merged overlapping files were reviewed grouped by Protocol, Auth, Transcript, Trajectory, UI and Feature Graph. The production code scan did not re-find:

- `ensureLocalProviderRegistrySynced`
- `ModelConnectionPort` / `ModelConnectionInfo`
- `AiSdkModelRegistry`
- `ForgeModelRef`
- `ModelInputMediaCapabilities` or the Runtime capability map
- Execution policies that identify reasoning strength or static format capabilities by concrete model

This integration's verification results:

- Conflict and session-open telemetry targeted tests: 6 files, 73 items passed.
- CLI Adapter/Bootstrap overlapping-file targeted tests: 3 files, 224 items passed.
- Root `pnpm typecheck` passed.
- Root `pnpm lint` passed with 0 errors; pre-existing warnings are not treated as new errors from this integration.
- Root `pnpm test:unit`: 1466 files passed, 1 skipped; 12416 items passed, 25 skipped.
- `git diff --check` and `oxfmt --check` on the files touched this time pass; the staging-added OpenAPI file was formatted at the same time.

The repo-level `pnpm fmt:check` is still blocked by the pre-existing `apps/spark-cli/tests/gb2312.js` encoded file and the vendored Electron fiddle HTML's illegal markup. The files added, conflict-resolved and directly adjusted this time have each passed format checks individually; the whole-repo formatter baseline is not worked around in Phase A by modifying third-party fixtures, and stays recorded as a Phase B gate baseline problem.

### Phase B handoff problem

The CLI sub-workspace's full typecheck cannot yet produce a valid result under the current install state. Running the Adapter/Bootstrap `tsc` directly reads the old dependency `dist` first; when building in Turbo dependency order, `@spark/contracts` resolves to Zod v4 from the root workspace, while that CLI package declares and depends on Zod v3. The resulting Plugin, Workflow, Workspace Hook and Tool Display type errors are not failures of the Provider conflict path, but direct evidence that the CLI sub-workspace install/lock/gate loop is not closed.

This problem is not worked around in Phase A by modifying business source. Phase B must first restore a reproducible CLI workspace install and dependency resolution, then bring Core, Adapter and Bootstrap build/typecheck/test into the automatic blocking gate.

## 10. Later staging-restoration scope ruling (2026-09-06)

The following is the ruling as of 2026-09-06; it is not the current open list. See the end of this section for later supersession.

Two groups of staging behavior were explicitly not restored at the time:

1. `SessionPane` syncing the remote Provider Registry again before send. Sync is already triggered when the remote environment is established, a Provider is saved, or account/credentials change; the brief delay when sending immediately after a save completes is acceptable behavior, and no pre-send sync barrier is added.
2. Automatically correcting existing Sessions' Provider/Model after an account connection change. Multiple connection states may coexist in the future, and a connection change does not mean existing session models become invalid; Account-first, first-model fallback and auto-switch logic are not restored.

Later closeout: the first item's boundary of not restoring the pre-send barrier stays; the second item's old event-driven batch rewrite was not restored, but effective resolution of existing selections has been uniformly implemented by Todo87/96/99, so account correspondence in the new architecture cannot be rejected on that basis. Account-first or first-model fallback must not be restored, and the historical `Configured Default` fallback must not be treated as the current contract. Separating saved intent from effective results and the established commit boundary remain valid, and the multi-connection scheme is kept only as Todo101 Draft.
