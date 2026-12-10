# Subagents Settings Command Style UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adjust the subagents management UI in the Settings panel to match the layout, density and interaction style of the commands settings page.

**Architecture:** Only adjust the `packages/ui` subagents settings presentation layer, without changing the runtime, service schema or subagent loading semantics. The list page reuses the commands section/header/search/grouped-list structure; the form page reuses the commands back-to-list/form-card structure, while keeping the subagent-specific model, color, tools checkbox and system prompt fields.

**Tech Stack:** React, TypeScript, Tailwind semantic tokens, existing Button/Input/Select/Switch/Textarea primitives, Vitest SSR UI tests.

## Global Constraints

- Follow the root `DESIGN.md`, using semantic tokens and existing UI primitives.
- Only align the subagents settings UI; do not change the CLI runtime, profile parsing, mention provider or session effective timing.
- P0 still only supports creating/editing user/global subagents; built-in agents are read-only displays.
- Keep the tools multi-select checkboxes, never falling back to a free-form textarea.
- Keep i18n copy in sync, never hardcoding user-visible strings.
- No automatic commits; commit only after the user explicitly allows it.

---

### Task 1: Align the Subagents list page to the Commands section style

**Files:**

- Modify: `packages/ui/src/settings/SubagentsSection.tsx`
- Modify: `packages/ui/test/subagentsSection.test.ts`

**Interfaces:**

- Consumes: `AgentSummary`、`AgentsCapability`、`ISubagentsService`
- Produces: commands-style subagent settings section with grouped dense list rows

- [x] Changed the list page outer wrapper from a full-page `bg-card` large container to a `space-y-4` section.
- [x] Top changed to left description and right icon ghost actions: add, open user directory, refresh.
- [x] Search box uses the same `Input size="lg" h-9 rounded-xl` as commands; the status filter select is kept.
- [x] Grouped by source into user and built-in groups, using `SettingsResourceGroupHeader` and `rounded-xl border bg-card + divide-y`.
- [x] Changed `AgentListRow` to a dense row: identity/description/path on the left, badges showing scope/model/tools in the middle, switch/edit/delete actions on the right.
- [x] built-in/readonly agents show no edit or delete; user agents keep switch, edit and delete.
- [x] Updated test assertions: add/open-directory hidden when not writable, list shown by groups, tools checkboxes still present.

### Task 2: Align the Subagent form page to the CommandForm style

**Files:**

- Modify: `packages/ui/src/settings/SubagentsSection.tsx`
- Modify: `packages/ui/src/i18n/locales/en-US.ts`
- Modify: `packages/ui/src/i18n/locales/zh-CN.ts`
- Modify: `packages/ui/test/subagentsSection.test.ts`

**Interfaces:**

- Consumes: `SubAgentConfig`
- Produces: command-style subagent create/edit form

- [x] Form page uses the same `Back to list` link button, title and description as commands.
- [x] Form body changed to a compact form card of `rounded-xl border bg-card p-4`.
- [x] Kept the name, description, model, color, tools checkbox and system prompt fields.
- [x] Delete action placed on the left of the form footer; save/cancel buttons on the right, keeping the action hierarchy.
- [x] Added the `settings.subagents.addDescription` and `settings.subagents.editDescription` i18n entries.

### Task 3: Verification

**Files:**

- Test: `packages/ui/test/subagentsSection.test.ts`

- [x] Ran `pnpm vitest run packages/ui/test/subagentsSection.test.ts`.
- [x] On any type or lint risk, ran the related package-level checks.
