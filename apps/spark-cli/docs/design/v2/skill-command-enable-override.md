# Skill / Command availability override (config.json)

## Goals

Allow disabling a single skill or custom command by **absolute path** through `config.json`, and a disabled item is removed directly in the discovery stage,
so that the "really available" set the agent sees is the filtered result.

## Config format

The key is the absolute path of the corresponding `.md` file (`SKILL.md` for a skill, and the command `.md` for a command):

```json
{
  "skill": {
    "/Users/me/.spark/skills/demo/SKILL.md": { "enable": false }
  },
  "command": {
    "/Users/me/.spark/commands/demo.md": { "enable": false }
  }
}
```

Semantics:

- Only entries with an explicit `"enable": false` are filtered.
- **Entries not listed are available by default** (a missing `enable` is treated as true).
- It goes through the unified config pipeline, and can be written in any scope (user `~/.spark/cli/config.json`, project `.spark/config.json` and so on);
  multiple scopes are merged by path key, and higher priority overrides lower priority.

## Implementation chain

1. **schema** (`packages/adapters/src/config/schema.ts`): `SparkConfigFileSchema` adds the `skill` /
   `command` fields, each a `Record<path, { enable?: boolean }>`, and `parseConfigFileToRuntimePatch`
   maps them to the `skillOverrides` / `commandOverrides` of the patch.
2. **contracts** (`packages/contracts/src/config/index.ts`): adds `ConfigKey.SkillOverrides="skill"` /
   `CommandOverrides="command"`, and `RuntimeConfig.skillOverrides` / `commandOverrides` (default `{}`).
3. **store** (`packages/adapters/src/config/index.ts`, `config-merger.ts`): merge writes into the store,
   `getRuntimeConfig` assembles, and cross-scope deep merge by key.
4. **adapter filter** (`packages/adapters/src/skills/index.ts`, `commands/index.ts`): adds the
   `disabledPaths` option, and `discoverSkills` / `discoverCommands` skip a hit after parsing. Because `loadSkill` /
   `loadCommand` / inspect all reuse discover, the filter is consistent across the whole chain.
5. **bootstrap** (`packages/bootstrap/src/skills.ts`, `custom-commands.ts`): takes from
   `config.skillOverrides` / `commandOverrides` the set of paths with `enable:false` and passes it to the adapter.

## Tests

- `packages/adapters/tests/config.test.ts`: the JSON `skill`/`command` fields map to the runtime override.
- `packages/adapters/tests/skills.test.ts`, `commands.test.ts`: `disabledPaths` filters out the corresponding item,
  and `load*` on a disabled item throws not found.
