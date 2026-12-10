# Plugin Import Entry Temporarily Hidden

## Background

Plugin import already has the base implementation of the frontend dialog and onboarding steps, but it still needs Agent-side support before it can be opened stably.

## Current behavior

- Settings - Plugin management: the "从外部 Agent 导入插件" ("import plugins from an external Agent") button is temporarily hidden.
- Onboarding - data migration wizard: the plugin import step is temporarily hidden.
- The Skills, MCP server and command import steps stay visible; the migration summary no longer counts plugin import selections.

## Restore condition

Once the Agent side finishes plugin import support, the plugin management entry and the plugin import step in the data migration wizard can be restored and counted in the migration task summary again.
