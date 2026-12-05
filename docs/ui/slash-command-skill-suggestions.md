# Slash Command Skill Suggestions

## Background

Users are used to typing `/` in the chat input to search available capabilities. Skills currently only show in the `$` trigger panel, so users entering the `/` menu cannot see enabled skills and wrongly think skills are unavailable.

## Product Semantics

- The `/` panel stays the capability discovery entry, showing slash commands, skills and subagents.
- Selecting a skill from the `/` panel inserts content using the existing `$skill` mention semantics; do not add a `/skill` command protocol, and do not let the agent side mistake a skill for a custom slash command.
- The skill list reuses the `$` panel's enabled state, provider filter, same-name folding and localized descriptions, avoiding inconsistency between the two entries.
- With an empty query, show groups in commands, skills, subagents order; with a query, each group reuses the existing fuzzy search, and the global keyboard default selection still picks the best item by unified scoring.

## Boundaries

- This change only affects the UI composer suggestion panel and mention serialization; it does not modify `@spark/protocol`, session stream, task queue, snapshot, or remote replayable/continuous semantics.
- Desktop and Web remote both read skills through the existing shared skill store; remote workspaces stay isolated by the existing `workspaceIdentity` binding logic.
- If the skill store is not loaded or errors, the `/` panel only shows loading/error state in the skill group, without blocking commands and subagents.

## Acceptance

- Typing `/` shows the enabled skills group.
- Typing `/code` matches skills like `code-review`.
- After selecting a skill, the input generates the existing skill mention markdown, and the send path is equivalent to selecting that skill from the `$` panel.
- The `/` panel still shows `/goal`, `/compact`, `/init`, custom commands and subagents.
