# Spark Plugin Store

Domain vocabulary for the plugin settings page and its marketplace browse/install experience. The 2026-07 store redesign introduced several terms that are easy to confuse. This file lists the intended meaning of each term.

## Language

### Marketplace and sources

**Official Marketplace**:
The single distribution channel operated by Spark. Its marketplace id is `spark-plugins-official`, and its content is builtin plugins plus CDN plugins. It is a "distribution channel", not an "author attribution": it may include plugins by community authors.
_Avoid_: calling claude-plugins-official the "official marketplace"; using "official" for every trusted marketplace

**Builtin Plugin**:
A plugin shipped inside the app package and seeded into the Official Marketplace at startup. It is a subset of the official plugins.
_Avoid_: preinstalled plugin, bundled plugin (fine in speech; documents say "builtin")

**CDN Plugin**:
A plugin in the Official Marketplace that is distributed as a zip package through the official CDN, verified by sha256, and downloaded and installed on demand.
_Avoid_: network plugin, online plugin

**Personal Source**:
Every plugin source the user adds personally: claude-plugins-official, git/GitHub/URL/local-directory marketplaces, inline plugins.
_Avoid_: third-party marketplace (claude-plugins-official also falls here, so "third-party" is a misnomer)

**Catalog Auto-Refresh**:
A throttled background refresh of the Official Marketplace catalog when the store page is opened. The user does not notice it. It covers the official marketplace only.
_Avoid_: mixing it up with Manual Refresh; calling it "check for updates" (the update badge is only a by-product of the refresh)

**Manual Refresh**:
A refresh of all marketplaces, triggered by the refresh button in the store page top bar. It is not subject to the auto-refresh throttle.
_Avoid_: refresh, check for updates (fine in speech; documents say "manual refresh")

**Session Reload**: Rebuilds the running instance of the same task while keeping the task identity and history. The automatic reload after an install waits until the current work ends safely, and does not replay the last request. State it separately from refreshing the marketplace catalog.

**Plugin Readiness**: The current session can actually use the plugin's capabilities. A successful install, being enabled, and the session instance being ready each fail to prove plugin readiness on their own.

### Store page structure

**Public Segment**:
One segment of the store list page. It shows entries in the official marketplace maintained by the product team. The published field `publisherType` is `official`, and an older catalog that does not provide it defaults to public.
_Avoid_: official tab, store tab

**Community Segment**:
Externally maintained plugins accepted into the official marketplace. They are published from `external_plugins/` as `publisherType: community`, independent of the purpose category.

**Personal Segment**:
The other segment of the store list page. It shows the catalogs of all personal sources, grouped by marketplace.
_Avoid_: third-party tab, my tab

**Featured**:
The curated area at the top of the Public Segment. The list is controlled remotely by the `featured` field of the official CDN catalog. It exists only in the Public Segment.
_Avoid_: mixing it up with Recommended

**Recommended**:
The curated area at the top of the Personal Segment. The list is maintained in the repository file `recommendedPlugins.json` (currently it promotes selected plugins from claude-plugins-official). It exists only in the Personal Segment.
_Avoid_: mixing it up with Featured

**Manage Installed View**:
The "Plugin management" entry at the top right of the marketplace opens a management view on the same page. It keeps the global defaults and project overrides, and can return to browsing while keeping the search, source and management scope. The more menu has only pause/enable and uninstall; update and restore-inherit use separate actions.

**UI Plugin**:
A plugin whose manifest declares valid `ui.surfaces` and whose published catalog entry carries `componentTypes: ["ui", ...]`. Before install, the catalog capability is used; after install, the actual manifest decides. Pausing does not change the category. Ownership, purpose and UI capability are independent dimensions. The UI area and search are both limited to the current source segment.

**Default UI Recommendations**:
A separate featured list for the Side Pane, delivered through `uiPluginRecommendations` of the client configuration interface and linked to the full marketplace catalog for display. A plugin can be recommended even if it is not installed or enabled; a click installs it, enables it, or opens the real panel, as needed. Dev installs and user installs are not added automatically. This differs from the full UI area inside the marketplace.

### Metadata

**Store Listing**:
The display metadata carried by a catalog entry: display name, icon, category, developer, links to the website, privacy policy and terms of service, hero image, example prompts. It describes "how to present it in the store" and does not affect plugin function.
_Avoid_: plugin metadata (vague, may mean the manifest)

**Plugin Manifest**:
The functional definition in `plugin.json` inside the plugin package (commands/agents/skills/hooks/mcpServers/userConfig...). It describes "what the plugin is and does".
_Avoid_: marketplace.json (that is the catalog, not the manifest)

**Example Prompt**:
A clickable prompt provided by the Store Listing. A click creates a new session with the prompt prefilled (not sent automatically). It is the only "new session" entry on the detail page (the former "Try now" button was removed on 2026-07-14).
_Avoid_: shortcut command, prompt template, try now

### Lifecycle states

**Plugin Lifecycle**:
The full product path from the user discovering a plugin, through viewing, installing, configuring, enabling and disabling, using, checking for updates, upgrading and persistence recovery, until uninstalling or restoring a builtin plugin. Every stage must verify both the visible UI state and the matching persisted or runtime result.
_Avoid_: calling only "install succeeded" the full lifecycle

**Restorable Builtin**:
A Builtin Plugin that the user uninstalled and that is in a persisted suppressed state. An app restart must not seed it again. It keeps appearing in the Public Segment and is cleanly restored through the "Install" entry.
_Avoid_: uninstalled CDN plugin, temporarily disabled builtin plugin

**Orphaned Installed Plugin**:
A plugin whose Personal Source was deleted while its install directory and user data remain. It can still be used, configured, enabled, disabled and uninstalled. It cannot be updated until the source is added again, and adding the same source again restores the catalog link.
_Avoid_: broken install, missing manifest, uninstalled plugin
