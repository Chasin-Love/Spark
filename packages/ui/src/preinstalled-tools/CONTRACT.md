# Preinstalled tools dialog

- The only management entry is the desktop Help menu; Web/phone get no new management entry, and remote workspaces are told only local management is available.
- It subscribes to and queries the utilityProcess full snapshot through usePlatform, never reading disk or saving install facts.
- Subscribe first, then query; after pushes arrive, late initial query results are ignored. Command receipts do not replace the snapshot.
- Cards render in tools[] order; display names come from the catalog projection, and purposes are looked up by toolId in i18n resources.
- Each card holds only its own request pending/error and delete-confirmation state; tool commands carry toolId and do not block other cards' operations.
- The auto-preinstall switch uses an independent request state; after save succeeds the owner-pushed new value is shown. Operation errors show inside the dialog, not as a Toast.
- Closing the dialog only unsubscribes, not canceling preparation. State, queue copy, progress, delete confirmation, and occupancy hints support both Chinese and English and light/dark themes.

- 04: cards show current version and target from installed and target respectively; during update or failure the old version still shows. The delete button and occupied size come from installed, so deletion is possible even with no target but an existing install.
