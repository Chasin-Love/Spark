# Windows Computer Control Settings Design

> 2026-08-17 update: the macOS settings surface has converged (see
> `2026-08-17-cua-settings-surface-minimization.md`); the picture-in-picture/background-mode/Helper-status/
> Input-controller rows are all offline, and macOS and Windows now share the minimal form of 「总开关 + macOS 权限行」 (master switch + macOS permission rows).

## Goal

Show the 「电脑控制」 (Computer Control) section on the Windows desktop settings page, reusing the existing official macOS
`zcode-cua` plugin master switch. The Windows section shows only the master switch, with no system-authorization content
(Windows has no macOS TCC permission model).

## Product Boundaries

- The macOS desktop shows the master switch + the Accessibility / Screen Recording permission rows (since 2026-08-17,
  no longer including picture-in-picture, background mode, Helper status or Input controller).
- The Windows desktop shows the same 「电脑控制」 (Computer Control) navigation entry, but its content is only the master switch.
- The Windows master switch shares the plugin management state and enable/disable logic with macOS; toggling it synchronously enables or disables the official
  `zcode-cua` plugin and its MCP and Skill.
- Linux, plain Web and mobile remote control do not show the 「电脑控制」 (Computer Control) navigation entry.
- No Windows-specific settings field, copy, protocol or runtime lifecycle is added.
- The semantics of remote workspace, mobile `/remote`, replayable message flow, owner, queue, snapshot and
  `workspaceIdentity` are unchanged.

## Page and State Boundaries

The settings page navigation is generated from explicit desktop-platform props, avoiding reliance on the user agent alone, which could make a Windows browser mistakenly show
desktop capabilities. The `ComputerUseSection` component stays the shared implementation for both ends, splitting "plugin switch capability" and
"macOS advanced settings capability" inside the component.

```text
SettingsPage(isMacDesktop, isWindowsDesktop)
  |
  +-- macOS Desktop ------> computer-control navigation ------> shared zcode-cua master switch
  |                                                |
  |                                                +--> macOS permission rows (Accessibility / Screen Recording)
  |
  +-- Windows Desktop ----> computer-control navigation ------> shared zcode-cua master switch
  |
  +-- Linux / Web / mobile -> no computer-control navigation generated

shared master switch
  -> pluginManagementStore.setEnabled(zcode-cua, next)
     -> success: the store confirms the new state, and the plugin MCP and Skill are toggled in sync
     -> failure: keep the original state and follow the existing toast error
```

A local Windows workspace may initialize the plugin management state and toggle the master switch, but does not start macOS TCC
permission queries or authorization guidance. Remote workspaces keep being rejected by the existing local-capability boundary.

## Implementation Scope

### Settings Page Configuration

Change the settings section configuration to be generated from caller-provided desktop-platform capabilities: macOS or Windows desktop includes
`computerUse`, other ends filter that section out. Both the first landing of the settings page and runtime navigation intents must fall back to a section actually visible on the current
platform; a blank page must not render because of a preference for the invisible `computerUse`.

### Computer Control Section

`ComputerUseSection` takes a Windows-desktop marker:

- macOS local workspace: render the master switch + permission rows (following the existing permission-capability judgment).
- Windows local workspace: initialize the official plugin state and render only the master-switch card.
- Non-local or unsupported platforms: render nothing.

Windows does not hide the advanced settings through CSS; component rendering and side effects themselves must both be bounded by platform capability, avoiding meaningless macOS
permission refreshes.

## Interaction and Error Handling

- The switch stays disabled without a workspace, consistent with the existing macOS behavior.
- It stays disabled while the plugin is toggling, avoiding concurrent enable/disable.
- On a plugin management service failure, follow the existing store error and toast, with no Windows-specific fallback.
- Windows shows no empty advanced-settings container or placeholder copy.
- Reuse the existing `SettingsGroupCard`, `SettingsRow` and `Switch`; no new visual styles or copy.

## Tests and Acceptance

Automated tests cover at least:

1. Both macOS and Windows desktop configs include `computerUse`; Linux/Web/mobile configs do not.
2. The Windows `ComputerUseSection` renders only the master switch and no authorization content; macOS no longer renders the offline
   picture-in-picture/background-mode/Helper/controller rows.
3. The Windows master switch calls the existing `setEnabled` flow of the official `zcode-cua` plugin.
4. The render conditions of the macOS permission rows are unchanged.
5. An initial preference or navigation intent for an invisible section falls back to `general`, and the settings page never goes blank.
6. The related unit tests, `pnpm typecheck` and `pnpm lint` all pass.

## Non-Goals

- Adding an authorization UI or any CUA-specific settings row for Windows.
- Changing the Windows CUA runtime, installation, signing, broker or tool capabilities.
- Opening CUA settings to Linux or Web.
- Changing the `zcode-cua` management behavior in the plugin page.
