# 10 · Plugins

Plugins are used to distribute extensions such as skills, custom commands, hooks and MCP. The CLI supports installation and marketplace management, no longer limited to local directories. The number, versions and default enabled state of plugins change, so the list is authoritative.

## Common commands

```sh
spark plugins list --json
spark plugins list --available --json
spark plugins marketplace list --json
spark plugins marketplace add /absolute/path/to/marketplace
spark plugins install example-plugin@example-market --scope user
spark plugins enable example-plugin@example-market
spark plugins disable example-plugin@example-market
spark plugins update example-plugin@example-market
spark plugins uninstall example-plugin@example-market --keep-data
spark plugins marketplace update example-market
spark plugins marketplace remove example-market
```

The example marketplace and plugin must exist first. `--scope` supports `user` and `project`; when modifying the project enabled config, specify the corresponding working directory. Install, enable, update and uninstall are different operations, so after finishing re-check the list, and verify with a new process.

`plugins list` can independently trigger the built-in plugin preparation, without first running a model conversation. Globally disabled plugins, missing resources or a failed preparation may also cause the list to be empty; look at the diagnostics first, and do not use a paid prompt as an initialization step.

## Local plugin

```text
example-plugin/
  .forge-plugin/plugin.json
  skills/greet/SKILL.md
  commands/hello.md
```

manifest example:

```json
{
  "name": "example-plugin",
  "version": "0.1.0",
  "description": "Example skills and commands",
  "skills": "skills",
  "commands": "commands"
}
```

For the skill and command content see [Skills](08-skills.md). The run config enables a local directory:

```json
{
  "plugins": {
    "enabled": true,
    "dirs": ["/absolute/path/to/example-plugin"]
  }
}
```

Verification:

```sh
spark plugins validate /absolute/path/to/example-plugin --json
spark plugins list --json
spark skills list --json
spark commands list --json
```

A plugin can carry local executable content. Before installing, review its hooks, MCP commands, dependencies and data access scope. validate only checks the structure and diagnostics, and does not prove the plugin is safe or that all functions are usable. A field in a compatible manifest does not necessarily have a runtime implementation either; the load diagnostics are authoritative.

## Data and reproduction

The default directory is `~/.spark/cli/plugins/`: the marketplace index, the install records, the version content in `cache/`, and the persistent data in `data/` are managed separately. The enabled state is also saved in the run config. Copying only the cache cannot fully restore the install and enabled state.

When a plugin needs persistent writes, use the plugin data directory and do not modify the plugin code directory. Before uninstalling, confirm whether to keep the data, and for batch experiments pin the version and archive a non-sensitive list. Do not automatically update the marketplace or plugins in a comparison experiment.
