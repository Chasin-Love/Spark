# Desktop help menu (top-right question-mark menu)

## Background

The Windows/Linux desktop once put an arrow combo menu in the top-right self-drawn caption bar, carrying window-level and help entries; alongside the workspace header's question-mark menu, the top-right entries were duplicated. Since 2026-09 (`ab48cad0bd` etc.), the Windows/Linux settings page, task page and draft state uniformly switched back to the shared question-mark help menu `WorkspaceHelpMenuButton`, and the arrow menu `WindowsCaptionMenuButton` is no longer mounted.

That left a gap: the arrow menu's 「资源管理器」 (Resource Manager) had only the macOS native Help menu path left, and Windows/Linux have no native menu bar, so they had no entry at all.

## Product semantics

- The top-right of all three desktop platforms and the Web shows only the question-mark help menu; where the question-mark button mounts is controlled by `WorkspaceHeaderActionSection` / `SettingsPage`.
- The first group: product docs, user community, report a problem, request a product feature.
- After a divider comes the desktop-only group: export logs, resource manager, check for updates, about Spark. Check for updates shows only in production and is hidden in Preview; about is the last item. The original commands are reused; when a download completes, show 「重启更新」/「Restart to update」 and a standalone version pill.
- Export logs reuses the system menu's main-process export implementation, with the UI showing in-progress and failure toasts through the shared help actions; report a problem keeps `includeLogs=true`. Web has no desktop group or divider.

## Implementation constraints

- Feedback, product docs and export logs reuse `createHelpMenuActionHandlers`; no new desktop command.
- Platform detection never sniffs `window` or UA inside `WorkspaceHelpMenuButton`; the mount point injects `isDesktop` (`WorkspaceHeaderActionSection` and `SettingsPage` already hold that value), keeping the Web side unharmed. The Web `IPlatformService` stub also implements `executeDesktopCommand` (a no-op), so it cannot serve as the desktop check.
- Test ids: trigger button `TID_WORKSPACE_HELP_MENU_TRIGGER`, resource manager item `TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER`.

## Tests

- Unit test: `packages/ui/test/workspaceHelpMenuButton.test.ts`: when `isDesktop` is true it renders the resource manager item and calls `OpenResourceManager`; when false it does not render.
- E2E: `packages/desktop/test/e2e/resource-manager/processes/resource-manager.test.ts`: open the resource manager window from the question-mark menu.

- About entry formal E2E: `packages/desktop/test/e2e/feedback/help/help-menu-about.test.ts`: really click the question-mark menu, verify the about window is visible and contains the app name and version; the check-for-updates item shows per product identity, and under production the click is verified to forward the existing IPC command, without downloading or installing. No model request needed; the user confirmed its promotion, and it joined the default desktop E2E collection.

### E2E additions for unpushed changes

| Scenario | Acceptance |
| --- | --- |
| English draft state, Chinese settings page | the about menu copy and order are correct, a real click opens the about window with the version |
| English draft state, Chinese settings page export logs | the desktop group's first item is export logs; a real click generates the ZIP, asks the system to locate it and ends the export toast; the original export implementation is reused |
| production initial state | check for updates shows; a real click receives the dev package `dev-skipped` receipt through the existing command |
| production state events | checking disables it; available version and download progress show their copy; download completion asserts the action copy and the version pill separately (never relying on parentheses or child-node whitespace joins); after closing and reopening, the version pill keeps the latest state |
| Preview | neither the draft state nor the settings page shows an update item, even with update events injected |

State events use a case-local synthetic `UpdateStatePayload`, verifying only main→preload→menu display, never modifying the real updater, and never downloading or installing. The tests no longer depend on the Node-side `SPARK_PRODUCT_FLAVOR` (which fixedly falls back to preview when the define is uncompiled); Preview is the default expectation; production must pass the expected identity explicitly and assert against the real menu.

```bash
SPARK_ENV=production SPARK_PREVIEW_IDENTITY=0 SPARK_E2E_HELP_MENU_FLAVOR=production pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/feedback/help/help-menu-about.test.ts
SPARK_ENV=test SPARK_PREVIEW_IDENTITY=1 SPARK_E2E_HELP_MENU_FLAVOR=preview pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/feedback/help/help-menu-about.test.ts
```

Both identity switches must rebuild; skip build is never set. Phone Web entry hiding is still covered by existing component unit tests; this round claims no new phone browser E2E.

2026-09-16 macOS arm64 verification: production / Preview each 4/4 passed. After the full production build, the run was redone with the same artifact due to a host interruption and a test-locator fix; Preview rebuilt the App after the identity switch, reusing the unchanged Agent artifact.

- production：`packages/desktop/.e2e-artifacts/desktop-e2e-20260916015817140-p11108-40c450981f4adf75/summary.json`
- Preview：`packages/desktop/.e2e-artifacts/desktop-e2e-20260916015910292-p13512-0267b1fc0528ad0b/summary.json`
- `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm lint`, `pnpm architecture:check --changed` passed; lint keeps 43 pre-existing warnings, 0 errors.
- Windows/Linux physical machines, phone browsers and the formal installer download/install were not verified; the cases are promoted; Docker suite admission is out of scope this round.

Promotion verification (2026-09-16): the formal path sets no manual-review or expected-identity parameter, default Preview 4/4 passed; it reused last round's verified Preview App/Agent builds. Artifact: `packages/desktop/.e2e-artifacts/desktop-e2e-20260916020532683-p21897-d5394bfcb8f7a780/summary.json`. The production explicit branch is unchanged, carrying the 4/4 evidence above.
