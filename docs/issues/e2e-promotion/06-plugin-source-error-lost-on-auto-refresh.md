# Plugin Catalog Auto-Refresh Drops the Add-Source Error

Status: needs-triage

Found in the 2026-10-17 promotion replay. Per the user's request: record only, do not modify business implementation, do not dodge the concurrency with delays.

- Case: PLM-LC-008 of `plugin-management-recoverable-failures.test.ts`.
- Repro: enter the plugin marketplace and immediately add a nonexistent local source. The backend returns `Marketplace source path does not exist`; the dialog keeps the input but shows no error.
- Evidence: the failure recording and desktop logs under `packages/desktop/.e2e-artifacts/pending-promotion-repair-finish-1-8-20261016-02001f1247/`. Adding the source failed at 12:15:33.279, taking 1744.9 ms; the auto-update completed at 12:15:33.632, taking 365.2 ms. The call durations show the auto-update started before the add failed.
- Root cause: after fetching the official catalog, `PluginStorePage` automatically calls `updateMarketplace`; it shares `runWorkspaceOperation`'s `operationVersion` with `addMarketplace`. The later-started background refresh increments the version, so the add-source catch drops the error because `ownsVisibleOperation()` is false. `handleAddMarketplace` reads from the store取不到错误，弹窗因此不展示提示。
- Spec: [plugin marketplace interactions](../../plugins/plugin-market-interactions-scope.md) requires failure feedback to be visible; a background refresh must not overwrite the current view's operation error.

```mermaid
sequenceDiagram
  participant U as Add-source dialog
  participant S as Plugin management Store
  participant A as Auto catalog refresh
  U->>S: addMarketplace, version n
  A->>S: updateMarketplace, version n+1
  S-->>U: Add failed, version mismatch, error not saved
  Note over U: Input kept, but no error shown
```

Acceptance: when the two operations overlap, the add-source error still shows in its dialog; background refresh completion does not clear it. After editing the input and successfully resubmitting, the error clears as a normal operation would.

## 2026-10-20 Continuation Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-921-pending-20261019` again showed the source error invisible. The Host returned addPluginMarketplace failure at `00:27:19.797` (1100.2 ms) and updatePluginMarketplace success at `00:27:20.844` (1059.2 ms). The background refresh started about 12 ms before the add failed, matching the known root cause's overlap order; the dialog error control始终未出现。
