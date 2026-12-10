# Plugin publishing: downloading plugins with extensions from the plugin store

> Status: the z-code side of §4 and §6.3 is implemented (store blocks incompatible versions, extension info shown before install, examples migrated out, 2026-11-07); the rest is design. The governing spec is [extension host](./extension-host.md). z-code code locations verified against staging `0e7fd207a2`; marketplace repo `zcode-plugins` verified against staging `b67164f9`.
>
> Prerequisite: MR !3556 (extensions answering approvals and questions, switching permission modes, re-confirming existing grants, context-inspector totals alignment, dot renamed to Jarvis) has merged into staging (2026-11-07). Jarvis and plugin API `1.4.0` in this document both come from that MR.

## 1. Problem

- The example plugins with extensions, Jarvis and context-inspector, live in z-code's `examples/plugins/` (migrated out on 2026-11-07, §6.3) and can only be loaded with the dev config `plugins.dirs`. Users want to download them from the plugin store.
- Plugin authors need the types package to write extension code. The types package is currently `private`, used only inside the repo ([extension-host.md](./extension-host.md) §17.9).
- The marketplace catalog has no version gate: each plugin lists only its latest version, and Spark does not check whether it can run that version. An old Spark would get "updated" to a new plugin version it cannot run, with no way to reinstall the old one.

## 2. Decisions

| Decision                                                                                                                          | Status                                       |
| --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Move the Jarvis and context-inspector sources to the marketplace repo `zcode-plugins`, which becomes the source of truth; list both | User decision, 2026-11-06                    |
| After the move, z-code keeps only test plugins                                                                                    | User decision, 2026-11-06                    |
| Publish the types package as `@zcode-dev/plugin-api` (`@zcode` is already taken); published manually by the user, notify the user before publishing | User decision, 2026-11-06     |
| Both official and community plugins may carry extension code                                                                      | User decision, 2026-11-06                    |
| Plugin-host compatibility is judged by version number only, no capability detection                                               | User decision, 2026-11-06                    |
| Only one `marketplace.json`. Accept that old Spark versions already installed on user machines will see, and can install, plugins they cannot use | User decision, 2026-11-06 |
| Use the plugin API version, not the App version (§3.1)                                                                            | User decision, 2026-11-07                    |
| The catalog lists only the latest version; when a new plugin version is incompatible the store blocks it: cannot install, and no update prompt (§4.3) | User decision, 2026-11-07       |
| No extra hardening for community extensions (§7)                                                                                  | User decision, 2026-11-07                    |
| Plugins themselves get only build and manifest validation, no plugin-authored automated tests; manual acceptance before listing (§6.1) | User decision, 2026-11-07               |
| UI plugins that only have MCP Apps pages and no extension do not declare a plugin API version for now (§3.1)                      | User decision, 2026-11-07                    |
| The store detail page shows "Contains resident code" and the requested grants before install (§4.4)                               | User decision, 2026-11-07                    |
| context-inspector is listed as usual. The marketplace repo delisted two context plugins (including `zcode-context`) on 2026-10-22; the reason was not recorded | User decision, 2026-11-07 |
| The test marketplace may list before the Spark release; the official marketplace waits for the release (§3.4)                     | Written per recommendation, not confirmed by user |
| Sources of plugins with extensions live in the marketplace repo under `ui-plugins/<name>`, without changing the build pipeline (§8) | Written per recommendation, not confirmed by user |

## 3. Versioning

### 3.1 One number: the plugin API version

- The App fixes a constant at build time: the plugin API version it implements. Currently named `EXTENSION_API_VERSION` (`packages/shared/src/extension-host/manifest.ts:14`; `1.3.0` on staging, `1.4.0` in MR !3556). It is not the App version.
- The types package version equals this constant. An engineering test pins the two equal (`packages/plugin-api/test/version.test.ts`).
- A plugin writes the range it needs in the manifest `extension.engines.zcode`, for example `^1.4.0`. Only `^x.y.z` and exact versions are supported ([extension-host.md](./extension-host.md) §5).
- Only plugins with extensions declare a version. UI plugins that only have MCP Apps pages do not declare one and are not judged for now; add this if an incompatibility ever appears (user decision, 2026-11-07).
- Why not the App version:
  - An App version can only express "minimum version", not whether the interface had a breaking change. When the host removes or changes a capability, there is no way to block old plugins with it.
  - The App releases frequently. Authors would have to look up "which App version introduced this capability"; with the API version, authors write whichever version their types package is.

### 3.2 How the App judges

```text
Fixed at App build time: plugin API version 1.4.0
Plugin manifest:         extension.engines.zcode = "^1.2.0"
Judgment:                same major, and the App version is not below the range floor -> compatible
```

| Plugin requirement | App plugin API version | Result                                              |
| ------------------ | ---------------------- | --------------------------------------------------- |
| `^1.2.0`           | `1.4.0`                | Compatible                                          |
| `^1.4.0`           | `1.4.0`                | Compatible                                          |
| `^1.5.0`           | `1.4.0`                | Incompatible: Spark update needed                   |
| `^2.0.0`           | `1.4.0`                | Incompatible: Spark update needed                   |
| `^1.4.0`           | `2.0.0`                | Incompatible: wait for the plugin author to update  |

- The judgment happens only in the App. Extensions run only in the App, and only the App knows the API version it implements. The extension host already judges this way when loading a plugin ([extension-host.md](./extension-host.md) §5: incompatible is judged `incompatible` and not loaded). This document adds the same judgment to the store and to update prompts.
- The UI only says "Spark update required", without naming a concrete App version. No "API version -> App version" mapping table is maintained.
- Plugins without `extension` are not judged; behavior unchanged.

### 3.3 Version-bump rules

| Change                                                            | Version                            |
| ----------------------------------------------------------------- | ---------------------------------- |
| New capability, new optional field, new optional parameter        | Bump minor                         |
| Removed capability, changed meaning, optional becomes required    | Bump major, avoid when possible    |
| Only fixing errors in type definitions, runtime behavior unchanged | Bump patch                         |

- Capabilities being retired are marked deprecated first. A deprecated capability and its replacement coexist for at least one minor.
- Bumping major forces every plugin to update `engines`. So bump major only when a deprecation transition cannot work.
- npm versions cannot be republished. Once the types package releases a version, that version is frozen; adding content requires a minor bump. Versions of the types package not yet published can keep taking content without another bump. Example: MR !3556 added the optional field `providerContextTokens` to `ContextComposition`, still within `1.4.0`.

### 3.4 Release order

The two marketplaces come from two branches of the marketplace repo (`docs/marketplace-channels.md` in that repo):

| Marketplace repo branch | Marketplace id           | Catalog                                     | Read by Spark?                                                        |
| ----------------------- | ------------------------ | ------------------------------------------- | --------------------------------------------------------------------- |
| `main`                  | `zcode-plugins-official` | `…/zcode/official-plugin/marketplace.json`  | Built in, read by default (`packages/shared/src/plugin-marketplaces.ts:48`) |
| `staging`               | `zcode-plugins-test`     | `…/zcode/test-plugin/marketplace.json`      | Not read by default; visible only after manually adding the URL in "Plugin marketplaces -> Add" |

```text
1. Host changes merge into z-code staging; plugin API rises to 1.N.0
        |
2. User publishes @zcode-dev/plugin-api@1.N.0 (1.N.0 is frozen afterwards, §3.3)
        |
        |-> Test marketplace may list first (per recommendation, unconfirmed): plugins write
        |    engines ^1.N.0 and merge into the marketplace repo staging branch.
        |    Only people who manually added the test marketplace and run a z-code staging build
        |    can install; older Spark versions show "Spark update required" in the store.
        |
3. The Spark release ships with plugin API 1.N.0
        |
4. Official marketplace listing (plugins merge into the marketplace repo main branch)
```

- The types package is published right after step 1: the marketplace repo build installs it, and the test marketplace listing requires it.
- Exception (user decision, 2026-11-07: "npm can be done first, no rush to publish"; marketplace changes go to the test marketplace first): before 1.4.0 is on npm, the marketplace repo keeps a `pnpm pack` tarball under `vendor/`, both plugins depend on it with `file:`, and `validate.py` reads the version from the tarball for the floor check. After the npm release, delete `vendor/`, change the dependency back to `"1.4.0"`, and regenerate the lockfile. The vendored tarball must be the same build as the future published 1.4.0 (verified 2026-11-07: the d.ts files are identical).
  The official marketplace must not list before the Spark release. Otherwise the catalog's latest version would be uninstallable by everyone, and users who already installed it would get no usable update.

### 3.5 Build-time checks

- Marketplace build check: the floor of `engines.zcode` must not be lower than the types package version used for the build. Example: building with `@zcode-dev/plugin-api@1.4.0` while `engines` says `^1.2.0` fails the build.
- Reason: the plugin may use capabilities that only exist in 1.3 or 1.4. Installed on a 1.2 host, the host judges it compatible, then calls fail with "method does not exist".
- Only version numbers are compared; there is no analysis of which capabilities the plugin uses (§2: no capability detection).
- Where the types package version is read from (marketplace repo practice, 2026-11-07): in the source package `ui-plugins/<name>/package.json`, `@zcode-dev/plugin-api` must be an exact version (like `"1.4.0"`, no `^`, `~` or range). The floor check reads this exact version, not the lockfile.
- Example: context-inspector's `engines.zcode` in the marketplace is `^1.4.0`. It uses `ContextComposition.providerContextTokens`, which only exists in 1.4 (the §3.3 example).

## 4. Marketplace catalog and store

### 4.1 Data flow

```text
plugins/<name>/.zcode-plugin/plugin.json (extension.engines, grant tiers requested by the extension)
   | marketplace build (build_dist.py)
   v
marketplace.json entry: componentTypes contains "extension"; extensionSummary { engines, grants }
   | CLI reads the catalog (adapters/src/plugins/marketplace.ts, bootstrap/src/plugins.ts)
   v
Store listing (protocol): carries the extension summary; the CLI does no judging
   |
   v
App: judges with its own plugin API version --> install button, "Update available", "Update all", extension notes on the detail page
```

### 4.2 Catalog entries

- There is only one `marketplace.json`, at an unchanged URL.
- At marketplace build time, when the manifest has `extension`, add `"extension"` to `componentTypes` and write an `extensionSummary`:

```jsonc
"extensionSummary": {
  "engines": { "spark": "^1.4.0" },
  "grants": ["sessions.fullAccess", "notifications"] // grant tiers the extension requests in the manifest, copied verbatim
}
```

- When the manifest's `extension` has no `grants`, the summary still writes `grants` with an empty array `[]` (the key is not omitted). When the CLI reads an old entry missing `grants`, it also treats it as `[]` (§4.3 "Fields").

- Optional `regions`: `("cn" | "global")[]`, declaring that the plugin is shown in the store only to users signed in from mainland China (`cn`) or only to users signed in from overseas (`global`). Omitting it means visible in all regions. The CLI keeps only these two values and dedupes; unknown values are ignored; if filtering leaves it empty, treat as omitted. This only affects store display; it does not restrict install or run; already-installed plugins are unaffected. See the policy in [Region-targeted display by sign-in region](../plugin-marketplace-ui-ux.md#按登录区域定向展示2026-11-17).

- The field is not named `extension`: for plugins without a `plugin.json`, the CLI synthesizes a manifest from the catalog entry (`createManifestFromMarketplaceEntry`), and an incomplete `extension` key would be taken as manifest content. `extensionSummary` is stripped when synthesizing the manifest, same as the store-listing fields.
- Old Spark is unaffected: the App's `componentTypes` is an open string array (`componentTypes: z.array(z.string())` in `packages/shared/src/zcode-protocol/index.ts`); keys the CLI does not recognize in the catalog are ignored when reading it.
- The new CLI needs a change: `inferComponentTypes` (`apps/spark-cli/packages/bootstrap/src/plugins.ts:1376-1386`) currently passes only `"ui"` from the catalog entry to the App; it must pass `"extension"` the same way.

### 4.3 How new Spark blocks

- The CLI puts `extensionSummary` into the store listing (`extensionSummary` on `zcodePluginStoreListingSchema`), without judging itself.
- Compatibility constraint: the store-listing schema is strict. A new field would make the old side fail to parse, and the store page would not open at all.

#### Layers the store listing passes through (verified during implementation, 2026-11-07)

```text
Local workspace:
Renderer -- MessagePort RPC (no validation) -- Window Host services -- stdio -- local CLI
                                       \_ sparkAgentService.getPluginsOverview: strict parse

Remote device (Scope selected per device on the settings page):
Renderer -- Window Host (@spark/rpc full forwarding, no validation) -- WS -- remote Server Core services -- stdio -- remote CLI
                                                         \_ strict parse on the remote side, same distribution as the remote CLI

Web and phone remote control: browser -- remote-control bridge forwarding (no validation) -- desktop Host services -- stdio -- CLI
(The web home page has no plugin management; pluginManagementService in packages/web/src/main.tsx reports unavailable)
```

- Only one layer parses the store listing with a strict schema: the services that call the CLI (`getPluginsOverview` in `packages/services/src/spark-agent/zcodeAgentService.ts`, using `zcodePluginsOverviewResultSchema`). The Renderer, the Window Host's remote forwarding, and the remote-control bridge do not parse; they only read by TypeScript type. So a version gap between Desktop and the remote Server does not cause a parse failure: an old Renderer does not read the new key, and a new Renderer that cannot read it treats it as "no extension summary".
- services and the CLI they call may be different versions: the CLI named by the `SPARK_AGENT_SERVER_COMMAND` environment variable, or the already-deployed CLI binary used as the remote fallback (`resolveDefaultZCodeAgentCommand` in `zcodeAgentProcessManager.ts`). So the CLI cannot add new fields unconditionally, and services cannot blindly send new parameters.

#### Approach: capability flag + request parameter (chosen, 2026-11-07)

1. The CLI declares `pluginExtensionSummary: true` in `runtime/capabilities`. The capability-result schema is not strict; old services ignore it.
2. Before fetching the store listing, services read the capability flag once: once per CLI connection, reusing `discoverCapabilities` from `independentPlanSupport.ts`. If it cannot be read (old CLI without the method, or a failed request), treat as unsupported.
3. Only when the capability flag is seen do services include `includeExtensionSummary: true` in the `plugins/overview` parameters. The parameter schema is strict; an old CLI rejects the whole request on the extra key.
4. The CLI writes `extensionSummary` in `availablePlugins[].listing` and `installedPlugins[].listing` only when the parameter carries `includeExtensionSummary: true`. Other methods do not carry it: install, uninstall, update results, and `plugins/resolveSuggestedReference`.
5. `"extension"` in `componentTypes` is passed as usual. It is an open string array; old Apps will not fail to parse it.

services (App side) and CLI:

| services | CLI | `plugins/overview` request              | Returns                 | Store                                                                  |
| -------- | --- | --------------------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| New      | New | With `includeExtensionSummary: true`    | With `extensionSummary` | Blocks by plugin API version                                           |
| New      | Old | No capability flag, parameter not sent  | Without                 | Same as today, no blocking; after install the extension host judges "version incompatible" (§4.5) |
| Old      | New | Old parameters lack the key             | Without                 | Same as today                                                          |
| Old      | Old | Not sent                                | Without                 | Same as today                                                          |

Desktop (Renderer) and remote Server (services and CLI ship in the same distribution):

| Desktop | Remote Server | Result                                                                  |
| ------- | ------------- | ----------------------------------------------------------------------- |
| New     | New           | With `extensionSummary`, blocks by the local App's API version          |
| New     | Old           | Without, no blocking                                                    |
| Old     | New           | With; the old Renderer does not read the key, no blocking, store opens as usual |
| Old     | Old           | Same as today                                                           |

- The store on a remote device also judges by the local App's API version, same as the local store, with no separate handling. Plugins installed on the remote side do not run extension code ([extension-host.md](./extension-host.md) §2), so the judgment and notes here are only informational for remote devices (implementation-time decision, not confirmed by user).

#### Fields

```jsonc
// listing.extensionSummary (protocol)
{ "engines": { "spark": "^1.4.0" }, "grants": ["sessions.fullAccess", "notifications"] }
```

- The CLI writes this field only when the catalog entry's `extensionSummary.engines.zcode` is a non-empty string. `grants` keeps only strings, and is `[]` when absent. All other keys are dropped, so only these two keys are on the wire and the schema can be strict. To add keys later, add another capability flag.
- The CLI does not check the range format (pass-through only). The App judges with the same function the extension host uses when loading a manifest: `isExtensionEngineCompatible` (`packages/shared/src/extension-host/manifest.ts`), against the App's `EXTENSION_API_VERSION`.
- When the App does not recognize the range format (for example a future new notation), it judges incompatible and shows "Spark update required": a newer App may recognize it.
- An installed plugin's `listing` comes from the latest catalog entry, so `installedPlugins[].listing.extensionSummary` describes the latest version, not the installed one.

#### When incompatible

- Store: the install button is replaced by a disabled "Spark update required" (the card and the detail page share the same button). The detail page adds a line under the summary explaining that Spark must be updated first.
- Installed plugins: when the latest version is incompatible, no "Update available" is shown (card badge, inline update button, update area on the detail page), "Update all" skips it, and "Check for updates" does not count it. The installed version keeps running as usual. Update prompts are currently computed by the CLI from version numbers (`adapters/src/plugins/version-compare.ts`); the App filters again by compatibility before displaying: `canUpdatePluginItem` and `needsPluginUpdate` in `packages/ui/src/settings/pluginStoreListing.ts`.
- The range covers only the store and the plugin list. Other install entries do not block (implementation-time decision, not confirmed by user): the plugin suggestion card in a session (`plugins/resolveSuggestedReference` carries no extension summary), the Side Pane's default-view recommendations (only MCP Apps UI plugins are recommended), and data sync pushing local plugins to a remote device.

### 4.4 Pre-install display (user decision, 2026-11-07)

- For a plugin with an extension, the store detail page shows "Contains resident code" before install and lists the requested grant tiers, reusing the tier wording from the grants dialog. When full access (`sessions.fullAccess`) is requested, a separate line explains what it means.
- This is informational only. The actual authorization still happens in the grants dialog at activation time ([extension-host.md](./extension-host.md) §17.7).
- Implementation (2026-11-07):
  - Only `listing.extensionSummary` is consulted; shown for both compatible and incompatible. Same position as the installed plugin's "Permissions" section (after the info area): when not installed this section is shown; when installed the "Permissions" section is shown.
  - Title "Contains resident code", with one line of explanation: once enabled, extension code runs resident inside Spark.
  - "Requested permissions": tiers are first narrowed along the session tier chain (`normalizeGrants`: full access includes read-write, read-write includes read), one line per tier, using the tier names from the grants facade (`extensions.grants.tier.*`, such as "Read and write sessions (includes full access)" / "Send system notifications"). Tiers the App does not recognize are shown verbatim. With no tiers, shows "Requests no permissions".
  - When full access is requested, a separate line uses the grants dialog's full-access text verbatim (`extensions.grants.dialog.fullAccessBody`).
  - Final line: this is only an explanation; after install the plugin must be authorized in the grants dialog before it can use these permissions.

### 4.5 Existing old Spark versions

| Existing version                     | In the store                     | After install                                                              |
| ------------------------------------ | -------------------------------- | -------------------------------------------------------------------------- |
| No extension host                    | Visible, installable             | The extension part does not run; only the plugin's other components remain |
| Extension host present, lower API version | Visible, installable, updatable | The extension shows "version incompatible" and is not loaded ([extension-host.md](./extension-host.md) §5) |

User decision (2026-11-06): accepted; no extra handling for existing versions.

## 5. The types package `@zcode-dev/plugin-api`

- Package name changed from `@spark/plugin-api` to `@zcode-dev/plugin-api`; import paths change with it.
- Drop `private`. LICENSE is Apache-2.0, matching the z-code open-source edition and the marketplace repo (user 2026-11-07 "do it", per recommendation). The package ships a `LICENSE` and a plugin-author-facing `README.md`.
- Version equals the plugin API version (§3.1). Types only, no runtime code ([extension-host.md](./extension-host.md) §17.9).
- Publishing is done manually by the user (`@zcode-dev` is our npm org; the user has publish rights). Notify the user before publishing. Before publishing, run `pnpm --filter @zcode-dev/plugin-api build` and `pnpm pack` in the repo and check the package contains only `dist/*.d.ts`, `LICENSE`, `README.md`, and `package.json`.
- It must be published before the official marketplace listing; the test marketplace can use the temporary copy under `vendor/` first (the §3.4 exception).

## 6. Migration

Prerequisite: MR !3556 has merged into staging (2026-11-07). The marketplace repo goes to the test marketplace first (types package from the temporary copy, §3.4). The examples in z-code are deleted together with the store MR (user decision, 2026-11-09): the sources are already in the marketplace repo and will only be changed there; keeping another copy in z-code would only drift further away from it. Problems found in acceptance are also fixed in the marketplace repo.

### 6.1 Verification (user decision, 2026-11-07)

- The marketplace repo runs only build and manifest validation on these two plugins (`validate.py` in §8); no plugin-authored unit tests or page tests.
- Manual acceptance before listing: on desktop, install from the test marketplace, enable, authorize, and walk the main flow once; check both light and dark themes and both Chinese and English.
  - Jarvis: send a message, streaming reply display, approve and answer questions inside the page, switch permission modes.
  - context-inspector: generated rate slots; the totals in the context-composition view match the input-box ring.
- Host capabilities remain covered by z-code's fixture E2E (§6.3).

### 6.2 Marketplace repo

See §8.

### 6.3 z-code (done, 2026-11-07)

- Deleted `examples/plugins/jarvis` and `examples/plugins/context-inspector`; the root `typecheck` no longer includes these two directories. The examples now live in the marketplace repo at `ui-plugins/jarvis` and `ui-plugins/context-inspector`.
- Deleted cases PLM-EXT-2C (context-inspector), PLM-JARVIS-1, PLM-JARVIS-2, and the helpers used only by them (`jarvis-example.ts`), the case list, and the replay fixtures. Verified with `git grep` that no other case uses these two examples.
- The host behaviors they asserted are mapped one by one to fixture cases (the "example plugins migrated out" table in the [coverage matrix](../testing/plugin-management-lifecycle-e2e-coverage-matrix.md)); none is left "uncovered". Behaviors previously covered only by example cases were added to fixture cases (two commits before the migration commit, so the migration can be reverted on its own):
  - PLM-EXT-2B: slots without text are not shown; category entries; the model and token of the final event; `providerContextTokens` equals the input-box ring; the page follows theme and language; closing the view tab and `onDidClose`.
  - PLM-EXT-P3B: after reloading the extension, row subscriptions receive `reset`; the tail window of a long history and paging backwards with `readRows` (`hasMore`).
  - PLM-EXT-P3C: rows arrive segment by segment during streaming; the turn fails (`turnHeader` is `failed`); after deleting the task, `sendToSession` reports `forbidden` and open row subscriptions do not end.
  - PLM-EXT-P3E: question options; switching back to build after full access; tool-row status in the row mirror.
  - PLM-EXT-JARVISHOST: the second model of `models.list`; the App-scoped view recovers after the extension host is killed; `dataPath` data survives an App restart; `grants.request` requesting full access.
  - PLM-EXT-P2D: `settings.update` writing a non-sensitive key.
- Assertions about the plugins' own pages were deleted (§6.1: plugins get only build and manifest validation plus manual acceptance).

### 6.4 What users see

- The plugin id changes from `jarvis@inline` to `jarvis@<marketplace id>`; same for context-inspector. Local data (brain sessions, personas, plugin settings, grants) does not carry over; the plugin must be enabled and authorized again.
- Display name: the host currently shows the manifest name in several places, so it is lowercase `jarvis`, for example in the grants dialog, toasts, and the plugin item name. The marketplace entry has `displayName`. During migration, confirm whether these places read it.

## 7. Community extensions (user decision, 2026-11-07)

- No extra hardening.
- Reason: community plugins can already run arbitrary code through MCP stdio servers and hooks, and that code can already modify `grants.json` and config files. An extension in the same process can impersonate another extension ([extension-host.md](./extension-host.md) §7.3); the added risk is small. The real boundary is "does the user trust this plugin's code", the same for all plugins with code.
- Keep the two existing layers: the activation confirmation after store install (§17.7, P3b), and the same-process notice in the grants dialog.
- Marketplace review: extension code is reviewed the same way as existing community plugin code.

## 8. Marketplace repo changes

| Location                                              | Change                                                                                                                                                                                                                                                          |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui-plugins/jarvis/`, `ui-plugins/context-inspector/` | Added: sources (`src/extension.ts`, `src/view/`…) and `package.json` (`build` script; version matches the manifest; depends on `@zcode-dev/plugin-api`). `scripts/plugin-catalog.mjs:33` only looks for sources in `ui-plugins/<name>`; keep that directory and do not change the pipeline (per recommendation, unconfirmed) |
| `plugins/jarvis/`, `plugins/context-inspector/`       | Added: `.zcode-plugin/plugin.json` (`extension.main: "./dist/extension.js"`), README, icon. `dist/` is built by `scripts/build-plugins.mjs` and copied over; not committed (already in `.gitignore`)                                                              |
| `marketplace.json`                                    | Two entries: `displayName`, `description_i18n`, `icon`, `category`, `keywords`                                                                                                                                                                                  |
| `build_index_entry` in `scripts/build_dist.py`        | When the manifest has `extension`, add `"extension"` to `componentTypes` and write `extensionSummary` (§4.2; write `[]` when there is no `grants`). Capabilities are only read from the in-package manifest, never self-reported by the catalog entry, same rule as the existing `ui` |
| `build_zip` in `scripts/build_dist.py`                | When packing, check that the file `extension.main` points to exists in the plugin directory; fail otherwise. Done at packing time because on the first CI run of `validate.py` the build artifacts do not exist yet (`dist/` is copied in only after `scripts/build-plugins.mjs` builds) |
| `scripts/validate.py`                                 | §3.5 plus the following: `engines.zcode` format is valid; the floor is not lower than the `@zcode-dev/plugin-api` version. The version is read from the exact version written in `ui-plugins/<name>/package.json` (§3.5: must be exact), not from the lockfile    |
| `tests/`                                              | Add python tests for the new `build_dist.py` and `validate.py` rules. These are the marketplace tooling's own tests, not plugin tests                                                                                                                            |
| Docs                                                  | One new document: how to develop, debug, and submit a plugin with an extension (load locally with `plugins.dirs`, build, list on the test marketplace); README gains the `extension` component type                                                               |

`scripts/build-plugins.mjs` needs no change: it builds from the `package.json` `build` script and copies `dist/`, regardless of plugin type.

## 9. z-code change scope (estimated)

| Location   | Change                                                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| shared     | Extension summary in the store listing; capability flag `pluginExtensionSummary` and `plugins/overview` parameter `includeExtensionSummary` (§4.3)  |
| CLI        | `inferComponentTypes` passes `"extension"`; puts `extensionSummary` into the store listing; strips it when synthesizing manifests                   |
| UI         | Store and plugin list judge compatibility: install button, "Update available", "Update all"; "Contains resident code" and permissions notes on the detail page (§4.4) |
| plugin-api | Rename, drop `private`, LICENSE                                                                                                                     |
| z-code E2E | Cases that used the example plugins switch to test plugins; new cases for the store blocking incompatible versions and for the pre-install display  |

## 10. Open questions

1. The test marketplace may list first (§3.4), and the source directory stays `ui-plugins/` (§8): written per recommendation, not confirmed by user.
2. LICENSE (§5).
3. Whether to rename the constant `EXTENSION_API_VERSION` to `PLUGIN_API_VERSION`. Only extensions declare versions today; leaving it for now.
4. Compatibility approach for the new store-listing field (§4.3): capability flag + request parameter is chosen. Remote-device stores also judge by the local API version, and other install entries do not block: implementation-time decisions, pending user confirmation.

## 11. Acceptance (at implementation time)

- New Spark: for a plugin whose catalog `engines` requires a higher API version, the store shows "Spark update required" and it cannot be installed.
- An installed plugin whose new version is incompatible: no "Update available" is shown and "Update all" skips it; the installed version keeps running as usual.
- Plugins without `extension`: store and update behavior unchanged.
- Store detail page: a plugin with an extension shows "Contains resident code" and the requested permissions before install; Jarvis shows the full-access line.
- Desktop and remote Server at different versions: the store still opens; the new field causes no parse failure.
- Marketplace build: fails when the `engines` floor is lower than the types package's exact version in the source package's `package.json`; packing (`build_zip`) fails when the `extension.main` file does not exist; `componentTypes` contains `extension`; the summary writes `[]` when there is no `grants`.
- Installing Jarvis from the test marketplace: it can be enabled, authorized, and used, and the plugin id carries the marketplace id; all the §6.1 manual acceptance items pass.
