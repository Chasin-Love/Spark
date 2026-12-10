# Settings Page Empty States

Empty states on the settings page uniformly use a transparent background and dashed border, so empty content does not share the same visual level as real resource cards.

## Visual spec

- Empty state containers uniformly use `border-dashed border-border`, with no `bg-card`, `bg-surface` or `bg-background`.
- Resource list empty states keep a compact layout with `rounded-xl px-4 py-3` and secondary body text.
- Empty states that guide creation may keep a title, description and action button, with larger vertical whitespace.
- Data chart empty states may keep a centered layout, but follow the same dashed border and transparent background rules.
- Empty states get no decorative icons; icons are only for real resource entries or actions with clear semantics.
- Loading, error, capability limit and no-workspace-selected are independent states and do not use the empty state visual spec.

## Scope

Currently covers the Plugins, Skills, SubAgents, Automations, MCP, Commands, Hooks and Usage empty states on the settings page.
