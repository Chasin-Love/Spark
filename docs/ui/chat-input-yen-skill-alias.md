# Chat Input Yen Skill Alias

## Background

The chat input uses `$` to trigger skill mentions. In Chinese and Japanese input environments, users may more easily type `¥` or the full-width `￥`, which fails to summon the skill panel.

## Goals

- When the user types `¥` or `￥` in the chat input, treat them as trigger aliases of `$` to summon the skill mention panel.
- The alias only affects trigger recognition semantics; it does not rewrite the user's typed character into `$` before input enters the editor.
- After picking a candidate, keep reusing the existing `$` skill mention token insertion and send parsing logic.
- The behavior is consistent across desktop, local Web and phone remote-control inputs.

## Boundaries

- The trigger extraction layer recognizes `¥` / `￥` and normalizes them into the existing `$` skill trigger branch.
- No separate `¥` trigger type, no separate panel, and no change to the `$` candidate source.
- Does not modify the protocol or agent parsing layers; the mention markdown after candidate selection keeps the existing `$skill` semantics.

## Compatibility

- The logic lives in the prompt trigger parsing layer of `packages/ui`; desktop, local Web and phone remote control reuse the same input component and panel logic.
- Does not touch `@spark/protocol` and does not affect session, continuous/replayable realtime message flow, remote-control snapshot or the task command queue.
- The existing `$` input, matching, filtering and mention insertion behavior is unchanged.

## Acceptance

- After typing `¥`, the skill mention panel opens as the `$` empty-query skill trigger.
- After typing `￥code`, skill candidates filter as `$code`.
- After picking a candidate, `¥code` / `￥code` is replaced by the existing skill mention token, with markdown still equal to `$skill`.
- The editor content is never rewritten to `$` the moment the user types `¥`.
- The existing behavior of normalizing a leading `、` to `/` is unchanged.
