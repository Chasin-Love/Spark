# Spark Feedback Tickets Skill Spec

## Goal

Add a workspace skill `zcode-feedback-tickets` that lets an Agent safely query, read, update and close feedback tickets through the Spark feedback ticket Agent API.

## Source

The API contract comes from the Feishu document "Spark Feedback Ticket Agent API Skill"; document address:

`https://internal-docs.example.invalid/redacted`

## Skill location

Place it in the project-level skill directory:

`/.agents/skills/zcode-feedback-tickets`

The project-level directory is chosen over the global one because this skill binds the Spark feedback ticket domain, state transitions and project handling flow, and should load with the z-code workspace.

## Trigger scope

Triggers when the user asks to handle Spark feedback tickets, the feedback platform, ticket number `ZCT-...`, read ticket context, download material bundles, update ticket progress, resolve tickets, transfer tickets, or batch archive/comment/reject/close.

## Key constraints

- Uses `SPARK_FEEDBACK_BASE_URL` by default, falling back to `https://feedback.example.invalid` when unset.
- Admin API authentication uses `Authorization: Bearer $SPARK_FEEDBACK_ADMIN_JWT`.
- If the token does not exist, go through the device authorization flow; never forge a token.
- Before write operations, read the ticket context and confirm the ticket number, status and user intent.
- The dangerous operation `delete` may run only on an explicit user request.
- After batch API returns, you must check `skipped`, not only `affected`.
- On development completion use `已解决` (resolved); do not use the old status `等待上线`.
- Do not leak the JWT, device codes or sensitive attachment content in the final reply.

## Content structure

- `SKILL.md`: core flow, authentication prerequisites, security boundaries and common command entries.
- `references/api.md`: the API list, parameters, states and curl examples compiled from the Feishu document.

## Verification

After creation, run the skill validation script:

```bash
python3 /Users/dev/.codex/skills/.system/skill-creator/scripts/quick_validate.py .agents/skills/zcode-feedback-tickets
```
