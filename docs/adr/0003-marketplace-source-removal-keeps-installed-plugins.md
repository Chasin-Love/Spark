# Removing a Marketplace Source keeps installed plugins

- Status: Accepted
- Date: 2026-07-15

## Context

A Personal Source acts as both a "discoverable catalog" and the "source of future updates", but an installed plugin has already been copied into the user-level
plugin storage and may hold configuration, enable state and data. If removing a source implicitly cascaded into an uninstall, an operation that looks like mere catalog
management would become destructive data deletion; if the plugin were hidden completely, a valid on-disk installation would lose its management entry point.

## Decision

Removing a Personal Source removes only the marketplace record and the catalog projection, not the installation, configuration, enable state,
cache or plugin data. An installation that remains enters the `Orphaned Installed Plugin` state:

```text
source present + installed
           |
           | remove source
           v
orphaned installed -------------------+
  | use/configure/enable/disable       |
  | uninstall                          | re-add same source
  | update unavailable                 |
  +------------------------------------+
                       source-associated installed
```

Orphaned plugins keep appearing in the Installed Strip, the details and the Manage Installed View. The UI must honestly show that the source is missing,
and no update may run before the source is re-added. Re-adding the same marketplace id/source re-associates the current installation and restores
listing and update capability; it must not automatically rewrite the user's configuration or enabled state.

## Consequences

- Source removal becomes a reversible catalog-management operation and causes no implicit data loss.
- Installation state and source state must be modeled independently; the UI must not infer "not installed" from "absent from the catalog".
- Update detection requires the source to exist; in the orphaned state only the currently installed version can be used.
- The user can still explicitly uninstall an orphaned plugin from the management page, with data cleaned by the normal uninstall rules.
- Lifecycle E2E must cover source removal, the orphaned state, continued use, re-association and the explicit uninstall path.
