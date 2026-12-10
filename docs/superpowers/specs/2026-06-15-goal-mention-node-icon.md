# Goal Mention Node Icon

## Background

The `/goal` structured command mention node in the chat input still uses the old bullseye-style icon, while the command chip, goal tool, goal verification and other places after sending already use the lucide `GoalIcon`. The same goal semantics show inconsistent icons before and after input.

## Goals

- Change the `/goal` command mention node icon to the lucide `goal` icon.
- Only replace the goal node icon path; do not change the command mention's color, size, copy or serialized markdown.
- `/compact` and plain slash command icons stay unchanged.

## Acceptance

- The SVG path rendered by the `/goal` mention node matches the lucide `GoalIcon`.
- `pnpm typecheck` and `pnpm lint` pass.
