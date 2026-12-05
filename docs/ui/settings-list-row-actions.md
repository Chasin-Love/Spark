# Settings List Row Action Buttons

## Interaction spec

- Icon-only actions on the right of each settings list row uniformly use `Button variant="ghost" size="icon-md"` (28px).
- Same-group icon buttons such as edit and delete use `gap-1` (4px).
- Standalone controls such as Switch and authorize use `gap-2` (8px) against the icon button group.
- With only one action, no extra placeholder spacing is made; the Memory row-end navigation arrow is not an action button and does not take button sizing.

## Current coverage

- Edit and delete on Commands, Hooks, SubAgents and MCP list rows.
- The more menu on plugin store list rows.
