# Onboarding migration wizard external Agent import steps

## Background

The settings page already has the basic ability to import Skills, MCP servers, plugins and commands from external Agents. Plugin import still needs Agent-side support, so its entry is hidden for now; the first-launch onboarding data migration wizard needs to cover the available Skills, MCP server and command imports first.

## Goals

- Add three available external import steps before the formal migration in the onboarding migration wizard:
  - Skills
  - MCP servers
  - Commands
- The plugin import step is hidden for now, because it opens only after Agent-side support lands.
- The proxy settings step is hidden for now; Agent proxy config is not migrated in the onboarding data migration wizard.
- Each step reuses the settings page import dialog's scanning, scope switching, refresh, source expansion, per-item selection, select all/deselect all, import target and import method interactions.
- The MCP servers step reuses the settings page MCP import logic, only merging config, with no symlink/copy mode shown.
- When entering the final migration step, import everything selected across the three available import steps together.

## Behavior

- The three available import steps scan on demand: the current category is scanned when the user enters the step, avoiding triggering all external directory reads on the first screen.
- The user may select no external import items and continue to the next step.
- "Start migration" is available when at least a session or any external import item is selected.
- External import results keep reusing the settings-sync result statistics, and the completion page uniformly shows the imported, skipped and failed counts.

## Compatibility

- Desktop and Web share the UI state; what can actually be scanned is decided by the settings-sync service.
- The Project target still depends on the current workspacePath; without a workspace the Project target is disabled.
- No Gemini-related sources are introduced.
