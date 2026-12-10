# 02 - With the Plugin Store Already Open, Clicking "Browse Plugins" from Settings Returns to the Conversation

Status: needs-triage

## Symptoms

The second case of `plugins/marketplace/plugin-localization-creator.test.ts`: the previous case ends with the main view on the plugin store. After opening Settings → Plugins → "浏览插件" ("Browse Plugins") (the `plugin-store-browse` click succeeds), `plugin-store-root` never exists within 30 s.

## Static analysis (not confirmed with runtime logs)

- The settings page's `onOpenPluginStore` (`packages/ui/src/SettingsPage.tsx:2100-2103`) calls `requestPluginStoreOpen` first, then `onBack()`.
- `handleOpenPluginStoreForScope` at `packages/ui/src/App.tsx:992-1000` only increments `pluginStoreOpenVersion` when the main view is already `plugin-store`, and does not call `preserveNextSettingsExit()` (only `handleNavigateToPluginStoreMain`, `:935-939`, calls it).
- `useWorkspaceMainViewSettingsExit` sees the main view at settings exit equals the one before entering settings, so `onExitSettings` returns to the conversation and the store is closed.

## Handling direction (undecided)

Also mark explicit navigation in the "already plugin-store" branch (or unify on one "explicit navigation to store" flag). Before changing, reproduce on mac with UI logging to confirm this is the path taken.

## Source

Failure triage of mac conversation job `ci-conversation-341152-1138993` (ff3ecc47).
