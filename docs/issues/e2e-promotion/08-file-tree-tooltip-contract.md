# File Tree More Button Does Not Provide the SBT03 Contracted Hover Tooltip

Status: done

Reproduced again in the 2026-10-17 promotion replay. Per user request, record only: no business code changes, no failing assertion removals.

- Case: `packages/desktop/test/e2e/ui-shell/navigation/sidebar-tooltips.test.ts`.
- Repro: open the project file tree and move the real mouse onto the "更多" ("More") button; the earlier delay assertions for the left entries all passed.
- Actual: the mouse hit the button, which has `aria-label="更多"` and a native `title="更多"`, but no shared Tooltip was generated. After waiting 5 seconds there is still no `tooltip-content`.
- Implementation: the more button in `packages/ui/src/workspace-file-tree/WorkspaceFileTree.tsx` wraps `SidebarNativeTooltip`; outside the `SidebarTooltipProvider` scope, that component keeps the native title. After the file tree moved to the right side it takes this branch, so this is not a missed mouse hit or slower tooltip timing.
- Evidence: the failure recording of replay `pending-promotion-repair-secondary-1-2-20261016-02001f1247`, plus the actual element, mouse coordinates and empty tooltip list in `packages/desktop/.e2e-artifacts/sidebar-tooltips-desktop/failure.json`; the previous round failed at the same spot.
- Spec: [SBT03](../../ui/sidebar-tooltips.md) explicitly lists the file tree button's 300ms tooltip and requires replacing the native title; [file tree](../../ui/workspace-file-tree.md) has moved the file tree to a standalone right-side tab.

Scope to confirm: whether SBT03's file tree requirement still applies to the right-side tab. If it does, this is a post-migration business regression; if the requirement only applied to the removed left file tree, the spec should be updated before adjusting the E2E. For now the failure cannot be counted as a pass just because the file tree moved right.

## 2026-10-18 Ruling and Verification

The user confirmed acceptance under the current scope: the left side keeps 300ms, the right side keeps its existing native title native, and the refresh button keeps using the shared custom tooltip. The old SBT03 scope is stale and is an E2E/spec issue. After the update, `pending-promotion-contract-tooltip-final-1-1-20261016-02001f1247` passed 1/1, verifying left timing, right tooltip, more menu, refresh and search clearing. After the menu closes, the test waits for the real closed state and refocuses the search box, so focus restoration on close cannot swallow input. No business logic changed.
