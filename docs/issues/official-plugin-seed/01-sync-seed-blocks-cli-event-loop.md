# The first official-plugin seed synchronously blocks the CLI event loop

Status: needs-triage

## Symptom

With a fresh HOME (first install, an official plugin version change after a CLI upgrade, each E2E spec), the first time the CLI resolves plugins it
seeds the entire official plugin cache (about 1100 files, 100MB). Measured on a local Windows machine on 2026-10-30:

| Scenario                                       | Time   |
| ---------------------------------------------- | ------ |
| Cold HOME, first `workspace/readPresentation`  | 8–15 s |
| Second `listProtocolSlashCommands` in the same process | ~0.8 s |
| `forge plugin list` (cold HOME, incl. CLI startup)    | 13.5 s |
| `forge plugin list` (cache ready, incl. CLI startup) | 4.2 s  |

## Root-cause evidence

- CPU profile call chain: `listProtocolSlashCommands` → `resolveForgePlugins` → `resolveOfficialPluginRoots`
  → `seedBundledOfficialPlugins` → `withOfficialPluginSeedLock`, where `writeFileSync`/`close` take about 6.9 s.
- The seed runs synchronously on the CLI event loop the whole time (`apps/spark-cli/packages/bootstrap/src/app/bundled-plugins.ts`).
  A `session/create` arriving at the same time only starts about 50 ms after the seed ends, so the user's first message waits 8–15 s.
- mac/linux not measured. In CI the related first-run cases only fail on Windows; suspected to be related to slower small-file writes on Windows (unconfirmed).

## To decide

Whether to move the seed out of the request path (for example async writes, background seed after startup, or seeding a single plugin on demand) needs the CLI owner
to design. The E2E side already isolates this cost with template cache warmup; see
[conversation-session-automatic-e2e-ci.md "Official plugin cache warmup"](../../testing/conversation-session-automatic-e2e-ci.md#官方插件缓存预热).
