# React Hooks Dependency Checks

## Goals and Boundaries

Enable `react/exhaustive-deps` and `react/rules-of-hooks` in the existing Oxlint.
The former checks missing dependencies, extra dependencies and some unstable references; the latter checks Hook call position and order.
No second linter is installed, and dependency arrays of business code are not auto-modified.

The config follows the root `.oxlintrc.json`. Enable the React plugin and these two rules in an override, keeping
the original unicorn, typescript and oxc plugins; no other React default rules are introduced at the same time.
The existing ignorePatterns, per-package lint entries and nested-config boundaries stay unchanged.
The component directories and CLI React source excluded by the root config must be explicitly included in the dedicated scan; nested configs still take effect per package,
and the Hooks diagnostics of the root lint must not be called a repo-wide result.

## Rollout Strategy

- `react/exhaustive-deps` starts as `warn`, with existing diagnostics reviewed and fixed one by one.
- `react/rules-of-hooks` defaults to `error`; the seven files found in the first scan on 2026-11-04 are registered precisely as
  `warn`, with diagnostics still visible. This exception covers same-rule diagnostics in those files; it is not a baseline frozen by line or count.
  Clean up file by file afterwards and remove the exception, without relaxing other rules or adding files.
- `pnpm lint` runs these checks automatically; CI/pre-push use the same entry.
- Do not use `lint:fix` to batch-fix Hooks. A newly added dependency may rebuild subscriptions or widen the render scope, and a removed dependency
  may drop a business invalidation condition; both need judgment with the owner, callers and runtime scenarios.

## Reading the Diagnostics

The number of diagnostics equals neither the number of bugs nor the number of Hooks. One dependency array can produce multiple diagnostics.
Especially when a whole object is passed to a helper, or a member function is called through `props.callback()`, the checker may
report both a missing object and extra member dependencies. Check the helper input boundary and the call receiver semantics first;
do not directly replace every member with the whole object.

```text
closure reads a value → check whether the deps cover it → human review of identity and invalidation semantics → runtime verification of the update scope
```

Even when `[props]` passes the check, it does not prove the deps are narrow enough. The scenario of a file-preview callback change propagating to an unrelated sidebar
still needs component commit-record verification; a static rule does not replace a React render regression.

## Acceptance

Engineering regression: `node --test scripts/test/react-hooks-lint.test.mjs scripts/test/source-size-policy.test.mjs`.
This regression is also part of the existing `test:architecture` entry. Verify missing/extra dependencies are visible, illegal
Hook calls in normal files are blocked, the precisely registered legacy files still warn, in-package runs inherit the config, and the original plugin rules are not lost.
Correct exact dependencies and whole-object dependencies keep the original rule semantics; the static check is not packaged as a performance proof.

The dedicated scan uses an independent temporary config with only the two Hooks rules enabled. The `--no-ignore` of Oxlint 1.60.0
does not clear the `ignorePatterns` in the config; adding that flag only on the root config still misses the ignored source.
List the source directories explicitly, and do not scan generated files, dependency directories or syntax-test fixtures wholesale:

```sh
audit_dir=$(mktemp -d)
cat > "$audit_dir/hooks.json" <<'JSON'
{
  "plugins": ["react"],
  "categories": { "correctness": "off" },
  "rules": {
    "react/exhaustive-deps": "warn",
    "react/rules-of-hooks": "warn"
  }
}
JSON
pnpm exec oxlint -c "$audit_dir/hooks.json" \
  --no-ignore --disable-nested-config --format json \
  packages/ui/src packages/desktop/src packages/web/src packages/web-share/src \
  packages/stream-animate/src packages/e2e-report/src apps/dev-docs/src \
  apps/spark-cli/packages/tui/src apps/spark-cli/packages/debug/src \
  apps/spark-cli/packages/office-runtime/ui \
  apps/spark-cli/packages/zcode-site-plugin/src/ui > "$audit_dir/result.json"
```

Keep the raw JSON; aggregate by rule, category, file and line. Missing, extra, unstable references, complex expressions,
cleanup ref and call-order issues are counted separately; human-review conclusions are listed on their own, and unverified items must not be marked fixed.

## First Scan Record

2026-11-04, based on `01100ad2c9`, Oxlint 1.60.0. The dedicated scan above covered the files under 2,662 source directories,
finding 446 deps diagnostics in 141 files, plus 18 Hook call-rule diagnostics. The root lint Hooks checks do not cover
CLI React source or the base component directory, but include helper scripts and tests, yielding 425 deps and
20 call-rule diagnostics. Comparing the same scope before and after enabling, the original non-Hooks diagnostics neither grew nor shrank.

| deps category                | count |
| ---------------------------- | -----: |
| missing dependencies         |   174 |
| extra dependencies           |   218 |
| reference changes every render |    24 |
| cleanup reads a mutable ref.current | 21 |
| dependency array has complex expressions | 9 |

Source locations and boundaries prioritized for review:

- `childToolList` of `ToolCallBlocks.tsx` reads `onOpenWorkflowRun`,
  `disableSummaryContentAnimation` and `animateDiffCountOnMount`, but deps does not list these three inputs.
- `feedScope` of `plugin-ui/adapters/usePluginUiSidePaneModel.tsx` reads `tab.remoteSessionId`,
  which deps does not cover; the scenario of it changing within the same component lifecycle needs verification.
- `handleOpenBrowserUrl` of `hooks/useAppPanels.ts` does not read `workspaceAbsPath` but lists it in deps;
  two close callbacks also keep the no-longer-used `currentSidePaneScope` and `setIsSidePaneCollapsed`.
- `v4/WorkflowNotificationToolRow.tsx`, when `onOpenRun` exists, rebuilds the JSX value
  `openRunLink` on every render, making the `renderContent` callback that depends on it update every time.
- `composerDraftGeneration` of `v4/SessionPane.tsx` is the invalidation signal for re-reading the external draft; although flagged as extra,
  it cannot be deleted directly. `currentTime` of `app-shell/SidePaneTabOverview.tsx` likewise needs to keep its relative-time refresh semantics.
- The paired object-and-member diagnostics in `SidePaneTabOverview` and `useGitAutoRefresh` first check the helper boundary;
  do not mechanically change them to a whole-object dependency.
- `resume-workflow-run.tsx` and `project-sidebar/grouped/task-row.tsx` return early before some Hooks,
  with 3 and 8 call-rule diagnostics respectively; the runtime risk depends on whether the branch switches within the same component instance.

This round only wires up the checks and registers the problems; no business dependencies were modified, and no static diagnostic was declared a reproduced product bug.
