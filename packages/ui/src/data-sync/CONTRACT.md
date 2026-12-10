# data-sync

Settings -> Data & stats -> Data sync page and its sync dialog (\`docs/remote/data-sync.md\`). Shown on desktop only.

- source = local base services; target = the device's source-settings attachment (\`useSourceSettingsServices\`); no workspace tab is opened, and no Host, connection, or Agent is created.
- \`domain/compare.ts\`: comparison pure functions (hash requests, row state, sorting, tri-state, batching, device result summary). When batching, child skills follow their topmost selected ancestor (the \`parentKey\` chain) into the same batch, ancestors first.
- \`app/categories.ts\`: the category adapter registry. Adding a category = implementing \`IDataSyncCategoryService\` + registering in \`DATA_SYNC_CATEGORIES\` + copy \`remoteSync.category.<id>\`.
- \`app/useDataSyncDialog.ts\`: the dialog state's only owner (selection, loading, pushing, generation).
- Model providers (read-only, not an \`IDataSyncCategoryService\`): \`domain/providers.ts\` (Personal Layer provider rows, API Key masking, state display) + \`app/useDataSyncProviders.ts\` (local \`providerSettingsService.getView()\` and \`providerProvisioningStatusService\` lane state / retry) + \`ui/DataSyncProvidersPanel.tsx\`. Not part of ticking or "push all"; the only data source of recent results is the Main coordinator's lane.
- \`domain/marketplacePlugins.ts\` + \`app/marketplacePluginSync.ts\`: marketplace plugins orchestrate the plugin management service's add / install into the \`IDataSyncCategoryService\` shape (export on the source end, import on the target end), composing with inline plugins into the "plugins" category. Both ends read User scope by their own Host's home (\`systemService.info\`) + \`configScope: "user"\`.

- \`ui/DataSyncEntry.tsx\` + \`domain/entry.ts\`: the old sync entries (connection wizard, Header, sidebar project menu, skill / MCP / plugin settings pages) uniformly open the dialog. \`resolveDataSyncEntrySourceServerId\` resolves the device from the tab's workspace identity (SSH / WSL / Docker; old formats return null), \`useDataSyncDeviceOnline\` takes the management snapshot's online state, and \`useDataSyncEntry().open({ sourceServerId, category, workspace? })\` opens the dialog and writes the device sync state. Available only when the platform provides \`requestSourceSettingsAttachment\` (desktop).
- \`ui/DataSyncDialogProvider.tsx\`: mounted under the window Root, holding the single dialog request and minimized state. All entries send the open command; with a dialog already present, the same instance is restored. Page unmount does not unmount the push. After device results are written the result version increments (\`useDataSyncResultVersion\`), the only signal for page refresh after a push ends.
- \`ui/DataSyncDialogContainer.tsx\`: the window-level dialog container (requests attachments, collects tabs); device results are recorded by the window-level Provider; after landing on disk a version-invalidation signal is published, and the data-sync page and the settings page with \`useDataSyncEntry({ onPushFinished })\` reread on version change, independent of which entry opened the dialog.

Invariants:

- The dialog binds one device connection (generation = \`online && targetServices\`). On generation change an in-flight push is marked failed and written into device sync state, late results are dropped by push session identity, and reload happens after coming back online.
- Closing the dialog is forbidden during a push, and there is no global cancel. A marketplace plugin row can be "stopped" per row during remote add / install: the dialog gets \`DataSyncPushControl\` injected via \`getService(target, control)\`; stopping issues \`cancelPluginOperation\` and fails that item as "stopped", not affecting other items or the push session.
- Minimizing unmounts only the modal content, keeping \`DataSyncDialog\` and its two state hooks; the bottom-right status bar can restore it, and it does not auto-expand at the end. generation, push session, categories, and ticks do not change with display state. Web / phone get no entry; no new persistence or background service.
- Pushes run serially by category; after each push (one category or push-all) ends, \`onPushFinished\` is called once, and device rows read the last result only from device sync state.
- \`afterPush\` only refreshes run state and is not part of the push session: after a category import ends it enters the dialog's serial queue and runs in push order, failures only logged. Push end, \`onPushFinished\`, and the next push do not wait for it.
- Push never deletes remote-only entries; yellow "difference" items are unticked by default, and the user may tick them to override.

```text
open -> list x2 -> contentHashes (items on both ends) -> compare -> tick
     → export → checkWriteAccess(15s) → import(createOnly|overwrite, expectedTargetHash)
     -> category results -> re-list (only recompute affected items' hashes); afterPush refresh enters the serial queue (not awaited)
     -> push ends -> onPushFinished(success|partial|failed)
offline -> generation+1 -> pushing categories failed -> operations disabled; online -> reload
```
