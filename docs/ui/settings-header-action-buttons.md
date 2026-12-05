# Settings Header Action Buttons

## Background

Settings sub-pages for skills, commands, MCP servers and so on place frequent actions right of the description text. To reduce visual jumps between settings pages, these header tool buttons unify into compact icon buttons.

## Interaction Spec

- Add, import, open-directory, sync, refresh and manage-style icon-only actions at a list's top-right use `Button variant="ghost" size="icon-md"` (28px).
- Only a semantic icon shows inside the button; copy is shown via `ControlHintTooltip`.
- The button must keep the same copy as its `aria-label`, preserving accessibility and i18n semantics.
- Icon size uses `size-3.5`, matching the skills page's new, import and refresh buttons.
- Adjacent action buttons in the same list header uniformly use `gap-2` (8px).

## Current Coverage

- Skills: new skill, import skill, refresh skill list.
- Memory: refresh project memory list.
- Commands: new command, open user command directory, refresh command list.
- Model settings: refresh model provider list.
- MCP servers: new MCP server.
- Plugins, hooks, subagents: the icon-only actions at their lists' top-right.
