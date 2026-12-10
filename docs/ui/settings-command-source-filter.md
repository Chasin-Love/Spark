# Settings Command Source Filter

The "命令" (Commands) section of Settings manages user-defined slash commands by Spark Agent source.

## Sources

- `forgeAgent`: the user commands directory is `~/.spark/commands`, the project commands directory is `<workspace>/.spark/commands`.
During migration the service layer keeps the `claudeCli`, `opencodeCli` and `geminiCli` descriptors for explicitly reading old directories and testing old file formats, but the UI no longer exposes these sources. When `agentSource` is not passed, all reads and writes default to `forgeAgent`.

## File format

- `forgeAgent` uses Markdown command files, supporting `description` and `argument-hint` in the frontmatter.
- The old `claudeCli`, `opencodeCli` and `geminiCli` formats keep explicit compatibility reads only and are not product entries.

## Service contract

`ICommandsService`'s `list`, `writeCommandFile`, `updateCommandFile`, `deleteCommandFile` and `getPrimaryUserCommandsDirectory` support an optional `agentSource`. When not passed, `forgeAgent` is the default, and `list` without it returns only Spark Agent commands.

`UserCommand.id` carries the source, scope and command name, for example:

- `forgeAgent:global:/review`

This keeps IDs distinct from historical ones, while the new UI works only around Spark Agent commands.
