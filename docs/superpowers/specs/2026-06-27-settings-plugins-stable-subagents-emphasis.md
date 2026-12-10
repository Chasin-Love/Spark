# Settings Plugins Stable Status and Subagents Scope Emphasis

## Goal

Plugin management is out of beta, so the settings page no longer shows a beta badge; at the same time, keep emphasizing the Subagents panel's current scope limit: no workspace-level create or edit.

## Scope

- The Plugins settings page main title shows only the title, no longer the `Beta` / `测试` (beta) badge.
- The Subagents settings page description keeps the basic explanation; the scope limit hint moves to the left of the save button in the add-subagent form.
- The scope limit hint has a leading info icon and uses `text-foreground`, keeping Chinese/English i18n.

## UI Requirements

- Neither the Plugins settings content title nor the left settings navigation shows a beta state.
- The Subagents scope limit copy shows left of the save button in the add-subagent form footer, with an info icon in front, using `text-foreground`; no hardcoded Chinese strings.
- On mobile and narrow layouts the title keeps a normal layout with no badge placeholder.

## Non-goals

- Do not change the plugin protocol, install logic or marketplace data.
- Do not add Subagents workspace-level create or edit capability.
