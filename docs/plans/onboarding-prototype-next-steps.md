# Onboarding prototype follow-up plan

Recorded: 2026-09-15. Branch: `prototype/onboarding-suggestions`.

## Confirmed requirements

- Fold the existing data migration into the new onboarding, avoiding two guides popping up in sequence.
- Keep the current three steps: work direction → UI mode → assistant preferences.
- UI mode adopts the general/coding modes already merged into staging; workspace memory follows the settings page terminology.
- This is still the prototype iteration stage; this document records requirements and suggestions, and does not mean the migration interaction is implemented or fully confirmed.

## Existing implementation facts

After `OccupationOnboarding` completes it renders the old `OnboardingDialog`. The old migration selection order is: sessions → Skills → MCP servers → commands → AGENTS.md → migration execution/result; the plugin and proxy settings steps are hidden for now.

Sessions come from Claude Code native history; other import categories reuse the external Agent resource import capability. The AGENTS.md step copies the Claude user-level CLAUDE.md to the Spark user-level AGENTS.md, requiring explicit confirmation before overwriting.

## Suggested interaction (to be confirmed)

Keep the three-step preference progress bar, making migration an optional branch at the end rather than expanding five technical categories into five mandatory first-run steps.

```text
Sign in / sign up (the order suggested earlier, pending product confirmation)
  → work direction → UI mode → assistant preferences
  → ready: start using (primary button) / import existing data (secondary button)
      ├─ start using → workspace
      └─ import existing data → choose content → confirm and import → result → workspace
```

- The ready page reuses the current visuals, dropping the old welcome page's repeated introduction. It says "用过 Claude Code 等工具？可以导入已有会话和配置，也可以稍后在设置中导入" (Used tools like Claude Code? You can import existing sessions and config, or do it later in settings).
- Migration never starts without the user choosing it; scanning happens on demand inside the import branch, distinguishing scanning, nothing found, and scan failure.
- The selection page shows five categories together: sessions, Skills, MCP, commands, user instructions; expanding a category picks the source and specific items, keeping the original target, import method and scope controls. With no workspace, clearly prompt that project-level import needs a project selected first.
- General mode can still import, hiding no capability by occupation or mode; use easy labels like "历史对话" (chat history) and "自定义指令" (custom instructions), keeping the technical names as secondary info.
- Action area: back / confirm and import; going back keeps the selection. Preview the actual import targets, conflicts and overwrite behavior. The AGENTS.md overwrite keeps the existing explicit confirmation.
- The execution page shows real progress; the completion page distinguishes success, skipped and failed, with an entry into the workspace. Reuse the existing exit-during-run confirmation; background migration and retry capability need separate confirmation, not promised up front.
- Existing users, users who finished preferences or already skipped migration are not re-prompted; settings keep an entry to start migration manually.

## Follow-up implementation list

- [ ] Confirm the ready page, the optional import branch, and where sign-in sits.
- [ ] Replace the old/new guide chaining with one unified flow entry, removing the repeated welcome step.
- [ ] Define separate persistence boundaries for preferences done and migration not chosen / skipped / done, avoiding one flag controlling every flow.
- [ ] Reuse the migration service and import controls, unifying layout and the scanning / empty / error / executing / result states.
- [ ] Keep overwrite confirmation, original-data protection, existing import scopes and dedup rules.
- [ ] Align desktop, remote workspace and phone capabilities; keep the shared-host, workspaceIdentity and continuous / replayable boundaries.
- [ ] Add tests, a formal spec and commit preparation only after the prototype is confirmed usable.

References: `docs/ui/onboarding-migration-flow.md`, `docs/onboarding-external-agent-import-steps.md`. Actual capability follows the current implementation.
