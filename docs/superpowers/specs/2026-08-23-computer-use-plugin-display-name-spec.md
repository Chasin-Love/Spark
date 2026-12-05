# Computer Use plugin display name spec

## Background

The CUA plugin's historical manifest name is `zcode-cua`, while Browser Use's internal slug is
`browser-use`. The official catalog has already set CUA's display name to `Computer Use`, but installed plugins,
capability groups, and some confirmation copy still format the old manifest name into `Zcode Cua`, leaving the two official
plugins with inconsistent user-visible naming styles.

## Goals

- All user-visible CUA plugin names uniformly use `Computer Use`; Chinese uses `电脑控制`.
- User-visible contexts that need a slug use `computer-use` (e.g. the MCP server name) and no longer treat
  `zcode-cua` as a product name.
- The model-facing Skill's canonical name is `computer-use`, with qualified name
  `computer-use:computer-use`; the producer and consumer Skill directories, sync scripts, and provenance
  must all use the same name.
- The `@spark/cua` package name, producer repo, producer pin, source paths, and macOS Helper
  bundle identity stay unchanged; this round provides no compatibility aliases for the old plugin ID or old Skill names.

## Plan

1. Continue treating the official marketplace listing's `displayName`/`displayNameI18n` as the authoritative source
   of display names; do not duplicate a set of display fields in the manifest that could diverge from the catalog.
2. The settings page's installed-plugin list, breadcrumbs, uninstall confirmation, and the Skills/Commands/Subagents/Hooks/MCP
   capability groups all display through the same listing display-name resolution logic; third-party plugins without
   a listing keep degrading to the original slug formatting.
3. The CUA repo only adjusts user-facing copy such as the plugin title and README/launcher logs, and renames the model-facing
   Skill from `zcode-computer-use` to `computer-use`; the manifest's `name: computer-use`,
   `mcpServers.computer-use`, package name, and runtime protocol fields stay unchanged.

## Invariants

- Install, enable/disable, uninstall, update, permission broker injection, and the MCP runtime namespace still associate by
  `computer-use@zcode-plugins-official` and `plugin:computer-use:computer-use`.
- The official Skill discovered via SkillPort must be `computer-use:computer-use`; publishing must not continue as
  `zcode-cua:zcode-computer-use`, and two official Skills must not be exposed at the same time.
- The display-name change must not alter the desktop continuous or Web remote replayable runtime paths, nor change
  the provenance/permission judgment of skills, commands, or subagents.
- When a marketplace listing is missing or unresolvable, the UI must safely fall back to the original canonical slug
  and must not fabricate or hardcode other plugins' names.

## Verification

- Unit tests cover Chinese/English display-name resolution for the CUA listing and use of the listing name in the installed-plugin list.
- z-code runs `pnpm typecheck`, `pnpm lint`, and the affected UI/plugin unit tests.
- CUA runs `pnpm typecheck`, `pnpm lint`, and the affected script/copy contract tests.
