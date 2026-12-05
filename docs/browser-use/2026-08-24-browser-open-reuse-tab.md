# open() Same-site Tab Reuse (reuseTab) Design Record

- Date: 2026-08-24
- Branch: `feat/browser-open-reuse-tab`
- Related ticket: BUA user feedback "every time it operates a web page it reopens a page, and after the task the built-in browser's right side is full of tabs"; also see ZCT-2090747918255304704 (same-topic ticket, whose real causes had two orthogonal leads: screenshot instant-failure and the settings page cutting off subscription).

## Background and Diagnosis

Tab pile-up is three factors stacking, all in the monorepo tool layer, unrelated to the desktop main process:

1. `browser.open(url)` unconditionally does `tabs.new()` + `goto()` (the old facade.ts implementation, from the old bugfix "open must create an agent-owned tab");
2. There is no code that reuses an existing tab by URL - `selection.ts`'s `urlMatchRank` only picks backends; tab reuse relied entirely on the model voluntarily following the documented `tabs.list() → get(id)` flow, with no code-level fallback;
3. By design tabs are not closed when a task ends (see `browser-use-plugin/docs/tab-cleanup-iab.md`), so the right panel only accumulates.

Note: the `navigate` command itself never opens a new tab - the main side's `resolveTab` (browserGuestManager.ts) already has a complete currentTab reuse chain; the problem is only `open()` and the model's call habits.

## Design (User-confirmed)

```
open(url?, { reuseTab = true } = {}):
  browser = getDefault()
  if url && reuseTab:
    tabs.list()                     // only this scope's agent-owned tabs, never hijacks a user tab
    selectTabForUrl(url, tabs):     // urlMatchRank, threshold rank <= 2 (same hostname)
                                    // rank 3 parent/child domains not reused (may be different sites, mis-jump risk)
                                    // same rank prefers active, otherwise the newest
    hit → activateTab (activates so the user sees it) → goto(url) in place → return
    miss / list failure → fall back to tabs.new() + goto (the reuse chain never blocks a task)
  otherwise (no url / reuseTab:false) → tabs.new() + goto
```

Key tradeoffs:
- **Default `reuseTab: true`**: a real fix must reuse by default; defaulting to false returns to the old soft-constraint path of "relying on the model's discipline".
- **Keep an explicit escape hatch**: when the model is halfway through filling a form and wants a same-site reference page, default reuse would navigate the form page away - pass `reuseTab: false` or `tabs.new()` to force a parallel tab.
- **`tabs.new()` semantics unchanged**, the main side untouched, no task-end recycling (user's choice, keeping tab-cleanup-iab.md's existing design).

## Change List

| File | Content |
|---|---|
| `apps/spark-cli/packages/core/src/browser-client/selection.ts` | new pure function `selectTabForUrl()` (shares `urlMatchRank` with `selectBrowserForUrl`) |
| `apps/spark-cli/packages/core/src/browser-client/facade.ts` | `BrowserTabs.reuse(url)` (single list + activateTab); `open()` wired in with a whole-path fallback |
| `apps/spark-cli/packages/core/src/browser-client/documentation.ts` | fallback docs: `open()` taught as the default navigation entry |
| `apps/spark-cli/packages/browser-use-plugin/skills/control-browser/SKILL.md`, `docs/overview.md` | model guidance synced |
| `apps/spark-cli/packages/core/tests/browser-client.test.ts` | 9 new cases (TDD): exact/same-domain/parent-child/no-match/list-failure fallback/no-url/reuseTab:false/active-first/newest-fallback |

## Verification

- core package browser-related 36/36 green; browser-use-plugin 35/35 green; both packages' typecheck passes.
- Command sequence assertions: the reuse path is `[list, activateTab{tabId}, navigate{url, tabId}]`; the fallback path is `[list, newTab, navigate]`.
- The desktop `bundled-agents` packaged copy is not git-tracked and is regenerated at build time, no syncing needed.

## Drive-by Fix: tool-contracts Guard Red (staging baseline)

Same branch `ea09daa8e7`: `js_reset`/`js_add_node_module_dir`'s metadata was out of sync with the permission/timeout declarations -
the `sideEffectScope` metadata said `system` while the permission side had long taken effect as `none` (unified to `none`, consistent with sibling-tool precedent); the two tools lacked
`metadata.timeoutMs` (filled `5000`, matching `SHORT_TIMEOUT.defaultMs`). Runtime approval and timeout behavior: zero change.
After the fix, the remaining known reds on the staging baseline: `bash-run-conformance` (hardcoded developer-machine absolute path), `io-boundary`, `runtime-module-boundary` (all unrelated to this branch, untouched).

## Release

Plugin version `0.3.1 → 0.4.0` (`88249773df`); the five version sources of truth are bumped in sync per
`docs/browser-use/2026-08-14-browser-use-plugin-version-0-3-0-spec.md`.
Risk of not bumping: desktop would hit the `0.3.1` stale seed, and the old SKILL.md plus the old api.json without the `open` declaration would fail to ship.

## Known Boundaries

- A model calling `browser.tabs.new()` directly still opens a new tab (explicit semantics, not closed off) - if pile-up is still seen in production, first check where the `newTab` commands come from in the model trajectory.
- Reuse matching only looks at the URL and does not sense page state; half-filled-form scenarios rely on the model passing `reuseTab: false` (taught in the docs).
- The policy of not recycling tabs at task end is unchanged; if an upper-bound recycle / one-click cleanup is wanted later, see point 3 in "Background" of this file and the `keep` mechanism in tab-cleanup-iab.md.

## Addendum (2026-08-24): manifest hideUnknown Blind Spot

Found during docs syncing: the REPL-injected `agent.browsers` is `asRuntimeObject()`'s hideUnknown proxy (facade.ts),
and `open()`, not declared in the `Browsers` manifest, gets hidden as **undefined** - the call SKILL.md teaches would TypeError outright.
Bare-facade unit tests never go through the proxy and cannot catch this defect. The fix (`d6fe5ae7be`):

- declare it in both manifests: core's `FALLBACK_MANIFEST` and the plugin's `docs/api.json` (the two must be maintained in sync);
- the old test asserting "open must be undefined" (which locked the old design of deliberately hiding open as a compatibility entry) was inverted into a visibility guard;
- a new case goes through the real `asRuntimeObject()` proxy path.

Lesson: **when adding a model-visible API, declare it in the manifest (both places) and test through the proxy path**; direct bare-object testing is a blind spot.
