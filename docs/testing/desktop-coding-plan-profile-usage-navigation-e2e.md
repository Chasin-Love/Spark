# Desktop Profile Usage Navigation E2E

## Scope

The `使用统计` ("Usage") entry in the avatar menu is a settings-page navigation entry and must cover two page contexts:

- The workspace sidebar footer avatar menu.
- The settings page sidebar footer avatar menu.

This case group only verifies navigation semantics, not Coding Plan entitlements, quota or Team Plan data. Usage data assertions stay in the Team Plan / Coding Plan dedicated E2E.

## Cases

| Case | Precondition | Action | Expectation |
| --- | --- | --- | --- |
| ECR-usage-01 | Desktop default workspace is open | Click `使用统计` in the workspace avatar menu | Settings page opens with the `usage` section selected |
| ECR-usage-02 | Desktop default workspace is open; already on the settings page `general` section | Click `使用统计` in the settings avatar menu | Stays on the settings page and switches to the `usage` section, without returning to the workspace |

## Test Placement

These two cases live in `packages/desktop/test/e2e/infrastructure/smoke/e2ecase-regression.test.ts` with the default workspace precondition. The test clicks the currently visible avatar menu and the `使用统计` menu item through shared test ids, so hidden workspace DOM retained by the settings page does not affect the assertions.
