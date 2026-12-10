# Plugin store ordering delivered by interface mode

## Function and boundary

The market ordering is limited to the category blocks of the public section; the later confirmed input box @ / + reuses the same config (see the end of this document). Code / Work ordering is chosen by the interface mode in the avatar menu.
`interfaceMode=coding` maps to `code`, and `interfaceMode=general` maps to `work`. The existing
Zustand, local preference and window broadcast mechanisms keep being used. Category membership still comes from the marketplace listing.category.

- Only existing categories and plugins are ordered: no categories are created, no plugin is moved to another category, and unconfigured items are not hidden.
- Configured items are shown first in array order; the remaining items keep the existing order. other is last by default, and its position can be set when configured explicitly.
- Unconfigured categories: productivity, developer-tools, utilities, finance, legal, template,
  then unknown slugs in code point order, and finally other. Unconfigured plugins: official PDF → PPT → Excel → Word first, the rest in the order of their localized display names.
- In an ordered list, a repeated item takes its first occurrence and whitespace at both ends is trimmed; a category or plugin that does not exist is ignored.
  The keys of `pluginOrder` use the exact category slug, and plugins are matched exactly by their full ID.
- When one mode is invalid or missing, that mode falls back to the default and does not inherit the other mode. An empty array means use the default order.
- The ordering of market Featured, the personal section, global search and the installed bar is not affected; managing installed plugins, install/enable/disable and runtime are unchanged. The restore plugin that is taken out of display on its own is covered in the section below.
- Each category shows 6 items by default, and the collapsed preview and the expanded list use the same ordering result.

### Category adjustment (2026-09-15)

- The `guides` category is cancelled, and the catalog definition of the built-in `forge-guide` is changed to `utilities`. The client merges the old cached
  `guides` into `utilities`, keeping the plugin, install state and behavior.
- A new known category `legal` is added, with the Chinese label "法律" and the English label "Legal"; no plugin is added for now.
- The test environment's Code / Work ordering removes `guides` and adds `legal`. Empty categories keep the existing no-display rule;
  once a new plugin declares `category: legal` in the future, it can be shown at the server-side position.
- Coverage: old guides merged with utilities, no guides title, bilingual legal label, an empty category generates no card, ordering by config when a legal
  plugin appears in the future. The migration changes only the category projection and the built-in catalog, not plugin IDs or functions.
- The list and the detail page share the category merge, so the detail of an old cache is also shown as utilities. Both orderings in the test environment have
  removed `guides` and placed `legal` after finance; switching between the two modes in a real dev run passed verification.

## Config contract

`data.configs.pluginStoreOrder` of `GET /api/v1/client/configs`:

```json
{
  "code": {
    "categoryOrder": ["developer-tools", "productivity"],
    "pluginOrder": {
      "productivity": ["lark-cli@spark-plugins-official"]
    }
  },
  "work": {
    "categoryOrder": ["productivity", "finance", "other"],
    "pluginOrder": {
      "productivity": [
        "tencent-meeting-cli@spark-plugins-official",
        "lark-cli@spark-plugins-official"
      ]
    }
  }
}
```

The IDs above are structure examples; when publishing, copy the IDs from the real catalog. Both fields of each mode can be omitted.
The client validates with a runtime schema at the service boundary; a malformed format never enters the sorter.

## State ownership and timing

```mermaid
flowchart LR
  N[Nacos client_config.yaml] --> S[GetClientConfigs merges fixed and conditional configs]
  S --> C[Separate ClientConfigService request cache]
  C --> H[usePluginStoreOrder display projection]
  M[Existing interfaceMode state] --> L[PluginStoreListView chooses code / work]
  H --> L
  P[Official market catalog] --> G[groupItemsByCategory]
  L --> G
  G --> V[Category blocks and expanded list]
```

- A separate `IClientConfigService.getSnapshot({ forceRefresh? })` reads the public fields,
  exposed through the plain `client-config` RPC channel; for details see the [config service contract](../client-config-service.md).
- The window Local Host config service is the only request/TTL owner of this chain; remote workspaces and mobile attachments reuse
  the same instance. The cache is isolated by endpoint/version/platform and valid for 1 hour; the UI adds no TTL cache.
- Only the plugin reads added in this MR are migrated; the old chains of subscription, security checks, forced update, off-peak, help and Built-in stay as they are.
- On opening the store, the config is read asynchronously and the catalog is shown at once by the default rules; when the config arrives it is reordered for the current mode.
- Switching mode only recomputes: it makes no request, does not overwrite the interface preference and does not reset the expanded state.
- A manual refresh pulls the ordering config in parallel; it does not wait for the config before refreshing the catalog. When a read fails, the current valid projection is kept, and the first failure uses the default.
- After a component unmounts, a service switch, or an older request completes, it cannot overwrite the new projection; a service switch cannot show the old service's config.
- A missing field (including a revoked config) is a successful default config and must clear the old ordering. There is no periodic polling or persistent migration.
- Desktop, Web and mobile share the UI/hook and read through an injected service; this feature does not touch the workspace
  identity, shared-host attachment, continuous or replayable session data paths.

## Server landing point

forge-server already supports `ClientConfigItem.Value:any`, and after a Nacos update is parsed successfully, the snapshot is replaced.
`GetClientConfigs` merges the fixed config in the database and the conditional config; for the same key, the conditional config that matches later overrides as a whole,
not by nested merge. The two modes go into the same value and are published atomically; two same-name keys, one per mode, cannot be used.
No new Go business interface or migration is needed; the server provides a Nacos example and a regression test that passes object order through.

## Impact surface (Feature Impact Brief)

Change layers: option-source, presentation. Mode: planning → implementation-handoff.

| UI scenario                       | Entry / shared implementation                                | Display owner / default source        | Validation and commit    | Authority / persistence        | Mode and isolation                              |
| --------------------------------- | ------------------------------------------------------------ | ------------------------------------- | ------------------------ | ------------------------------ | ----------------------------------------------- |
| Public category browse / expand   | PluginStorePage → PluginStoreListView → groupItemsByCategory | hook config projection / old ordering | service schema; read-only | Nacos / Host in-memory cache  | shared by desktop/web/mobile, plugin state not changed |
| Interface mode menu               | Existing interfaceMode setting                               | Zustand / normalizeInterfaceMode      | existing setInterfaceMode | local preference and window broadcast | coding/general map to code/work          |
| Featured / personal / search / installed | Their own selectors in the same ListView              | Existing catalog / install state      | no new action            | existing sources               | ordering fully isolated                         |

What is shared is the list component, the config source and the catalog; the filtering, ordering and install actions of each entry keep their original semantics.

| Level          | Relationship                                          | Evidence / checkpoint                                                  |
| -------------- | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| must-inspect   | service config → hook → category ordering             | ClientConfigService.getSnapshot, PluginStorePage, groupItemsByCategory |
| must-inspect   | interfaceMode → ordering rule choice                  | useIsGeneralMode, StoreProvider                                        |
| should-inspect | ordering → the first 6 items before collapse and the rest | PluginStoreListView                                                |
| invariant-only | search / featured / personal / installed selectors    | pluginStoreListing, PluginStoreListView                                |
| invariant-only | install / runtime / workspace isolation               | no change to the management service or the Agent protocol              |
| evidence-only  | schema, service, ordering and browser tests           | coverage table below                                                   |

CodeGraph: neither of the two workspaces has `.codegraph/`, so indexing is skipped by convention, and rg is used to locate the real callers.
Static trace depth 2: Page → ListView → groupItemsByCategory; service → provider → client/configs.
Graph drift: the existing interface-mode capability lacks public store ordering semantics; this change adds an explicit capability and code seeds.
State is committed only in the existing interface mode setting; the ordering config writes no local preference, plugin catalog or task.

## Decision and coverage handoff

The user confirmed two boundaries: the public categories are the limit; unconfigured items are appended and other can be ordered explicitly. There are no open product questions.
Main dimensions: code/work × valid/missing/invalid config × first load/switch/refresh × expanded/collapsed.
Platform/theme/language are verified as representative combinations; session delivery and the plugin lifecycle are unchanged, so their Cartesian product is pruned.

| ID     | Setup → action → assertion                                                                  | Evidence              |
| ------ | ------------------------------------------------------------------------------------------- | --------------------- |
| PSO-01 | Same catalog and two-mode config → switch the existing mode state → categories and plugins each reorder, request count unchanged | ordering unit test + browser |
| PSO-02 | No config / empty config / corrupted mode field → browse → default ordering, the other mode is still valid | schema + ordering unit test |
| PSO-03 | Repeated / unknown IDs, an explicit other item → order → first occurrence valid, no additions, removals or cross-category moves | unit test |
| PSO-04 | Config not returned / network failure → browse → catalog visible; a failed refresh keeps the old projection | hook + service test |
| PSO-05 | Two services or an older request arrives late → switch service / refresh → does not overwrite the new result | hook test |
| PSO-06 | More than 6 items → expand / collapse → all items in one consistent order and the expanded state is kept | browser |
| PSO-07 | Featured / personal / search / installed on the same page → switch mode → original ordering unchanged | browser / existing unit test |
| PSO-08 | Nacos nested arrays for both modes → parse / override / JSON serialize → both levels of array order preserved as is | Go test |
| PSO-09 | Official restore plugin installed and featured → browse and search in both modes → hidden in all market entries, a same-name personal plugin kept | browser + real dev |

Browser cases go in `packages/ui/test/browser/manual-review/pending/plugin-store-mode-order.*`,
using the real ListView, hook and interface-mode Zustand, injecting limited service responses; they do not depend on models or online config.
They cover desktop/390px, Chinese/English and light/dark themes. They verify shared UI interaction and do not pass for full Electron/remote-control chain acceptance.

## The legacy session restore plugin leaves the market display

- `restore-legacy-sessions@spark-plugins-official` no longer appears in store featured, categories (including expanded), search or the installed quick bar; Code / Work, desktop and mobile Web use the same rule.
- The shared `PluginStoreListView` filters the full plugin ID before the category, featured and search derivations, so an old catalog cache or the server's featured list cannot make it reappear; a same-name plugin from the personal source is not affected.
- This change only removes the market display entries and keeps the plugin package, the installed state and the plugin management page, so that hiding the entry does not leave an existing install unmanageable. The ordering config is not responsible for listing and delisting; the currently delivered config does not reference this plugin, so Nacos needs no change.
- Browser regression covers the official plugin installed and listed in featured, both modes, search and a same-name personal-source plugin.
- On 2026-09-15 two sets of browser cases passed (1200px/en-US/light, 390px/zh-CN/dark); in real Electron dev, switching the two modes through the avatar menu showed zero market entries and zero search results for this plugin. typecheck, lint (43 existing warnings, 0 errors) and the architecture check passed.

## Verification record of this change

- 114 targeted unit tests for schema, category ordering, service cache, hook races and adjacent features passed.
- Browser cases passed: 1200px / en-US / light, 390px / zh-CN / dark; they verify the real shared component,
  hook, Zustand mode preference and DOM order, including delayed config, failure, revocation and expanded state retention.
- `pnpm typecheck` passed; `pnpm lint` has no errors and 43 existing warnings; the architecture check has zero violations.
- The feature graph's new nodes, edges and code seed checks passed; the graph baseline already has 4 dangling edges, and this change adds 0.
- The config and application/client_config package tests of forge-server passed.
- On 2026-09-15 the real test environment chain was completed: MSE `forge_test / FORGE / client_config.yaml`
  had only `pluginStoreOrder` appended, the original 14 config items stayed unchanged; it was published with the original MD5 and read back exactly.
  The online test backend `/api/v1/client/configs` then returned a fully identical object, and the server was not restarted.
- The current workspace started Electron with `mise run dev`, and the real Host config RPC obtained the new config through the store's manual refresh.
  Switching "Coding mode / General mode" (the menu labels) through the avatar menu verified that the Code order is developer tools, utilities, productivity,
  finance, guides; the Work order is productivity, finance, utilities, developer tools, guides.
- The first three developer tools in Code are GitHub, GitLab, Alibaba Cloud CLI; the first four productivity items in Work are Lark,
  Tencent Meeting, DingTalk, WeCom. After expanding all categories, the configured prefix order was verified item by item against the server config,
  category members stayed consistent with the installed bar, the expanded state was kept before and after switching, and no new ordering config RPC was added.
- On the first open, the old order was used because the Host had cached the config before publishing; after a manual refresh it took effect, which matches the 1-hour cache contract.
  The server loading Nacos in real time does not mean it actively pushes to clients that are already open.
- A real mobile shared-host joint run was not done; the browser cases are still manual-review/pending and are not claimed to have entered formal CI.

## Input box @ / + reuses the ordering

- The two entries share `usePluginsMentionProvider`: only enabled official plugins inside the authority catalog are sorted by market category and in-category order, flattened into one column; personal-source plugins follow, keeping discovery order, and conflicting items are visible but cannot be selected.
- A shared pure sorting function is extracted for the market and the Picker, including guides → utilities, the default category order, explicit other ordering and the localized-name fallback. When the config is not yet there, failed or revoked, the Picker keeps the original discovery order and does not block editing or the menu.
- The category is variable listing display information of the target Host, joined by the full plugin ID; it does not change the identity, capabilities or enabled state frozen by the Session, and does not add plugins from the market.
- `plugins/referenceCatalogWithCategory` reuses the original query implementation and only adds the category display field. The original method keeps its old response structure. A new-version service falls back to the old method only when the new method returns -32601; other errors are thrown as they are. When the old catalog has no category, the original order is kept.
- The config request is still cached and merged by the window Local Host's ClientConfigService; it is requested only when the Picker opens, late results after closing are dropped, and a Code/Work switch only reorders locally. A remote workspace keeps its own catalog authority, and mobile keeps sharing the attachment Host.

```text
workspace/session catalog ── enabled and conflict state ─┐
target Host listing ── category (display-only) ──────────┼─ shared ordering ─ search match score (ties keep order) ─ @ / +
window ClientConfigService ── Code/Work config ──────────┘
```

| ID     | Scenario and assertion                                                                         | Verification              |
| ------ | ---------------------------------------------------------------------------------------------- | ------------------------- |
| PSO-10 | The same catalog has the same Code/Work order in the market and the Picker's official subset; personal items keep their order | pure function / Provider unit test |
| PSO-11 | Config not yet there / failed / late after closing / revoked does not block, and a mode switch sends no request | Hook + browser     |
| PSO-12 | Session identity frozen, category updatable, the old method does not return the new field, the new method adds category | protocol test |
| PSO-13 | New method -32601 falls back to the old method, other errors do not fall back                  | service test              |
| PSO-14 | The real @ and + entries have the same order; search match score first, conflicts not selectable, disabled hidden | browser         |

### Input box ordering verification record

- UI/Hook/market shared ordering and service degradation: 4 test files, 44 items passed; CLI protocol 4 items passed, covering old-entry field retention, new-entry category projection, frozen Session and workspace authority.
- Browser cases of the real @ / + components: two sets passed at 1200px/en-US/light and 390px/zh-CN/dark; the existing market browser regression passed two sets. The cases replace non-plugin data sources such as files/skills/sessions, and keep the real plugin provider, the mention hook, the config hook, the Lexical @ panel and the + menu.
- After restarting the current workspace dev, the real Host's config and reference catalog RPCs succeeded. In coding mode the official plugins start with GitHub, Alibaba Cloud CLI, Android Emulator; in general mode they start with Lark, Tencent Meeting. The rendered official entries of @ / + in coding mode are in the same order; the tail of personal entries differs in the mounted range because of virtual scrolling, so the consistency of the full catalog is not inferred from the DOM count.
- Root typecheck, bootstrap typecheck, lint (43 existing warnings, 0 errors) and the architecture check passed. A real mixed-version run with a phone or remote old Agent was not done; the compatibility fallback is verified by protocol and service tests; no message is sent, and no session capability or model config is changed.
