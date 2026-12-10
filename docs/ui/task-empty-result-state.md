# Task Empty Result State

## Background

When a Task has been created but has no visible messages, the old UI fell back to a nearly blank chat area. The user could still see the mode capsule in the input area, such as `Plan`, which was easy to misread as "the plan panel has state but its content did not render".

## Spec

- A new draft still shows the original welcome empty state.
- A historical task still shows loading during the `creating` / `restoring` / `submitting` phases.
- When a task is bound, messages are empty, there is no visible error, and it is not in a recovery phase, the chat area shows a lightweight empty-result hint.
- The empty-result hint only says this turn produced no displayable content; it does not interpret the mode capsule as plan content.
- Copy must go through i18n; styles use design system semantic tokens, compatible with desktop, Web, narrow mobile screens, and light and dark themes.
