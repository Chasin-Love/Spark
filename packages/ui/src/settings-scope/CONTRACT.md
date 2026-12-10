# settings-scope

The settings page Scope menu groups by device (the "Scope menu grouped by device" section of \`docs/remote/data-sync.md\`). Shared by plugin, MCP, skill, command, subagent, and hook pages; the memory switch reuses its device "User" item, and file viewing still uses the separate local project menu (\`docs/remote/memory-settings.md\`).

- \`domain/scope.ts\`: pure functions. \`buildSettingsScopeGroups\` (local first, one group per online device; offline devices not listed), \`resolveDefaultSettingsScopeKey\` (the "User" of the device the current workspace is on), \`resolveSettingsScope\` (ready / offline / missing).
- \`app/useSettingsScope.ts\`: the Scope state's only owner. Projects come from the config directory table, device names and online state from the management snapshot, and a remote "User" via that device's source-settings attachment (\`ensureSourceSettingsServices\`) + \`systemService.info().homedir\`.
- \`app/useSettingsScopeForm.ts\`: the settings page form's device owner (shared by subagent and hook pages). \`useSettingsScopeForm<T>(scope)\` returns \`{ form, openForm, closeForm }\`: \`openForm\` opens the form with the current device as owner, and \`form\` only yields form values owned by the current device.
- \`ui/\`: the form-internal menu's device context \`SettingsScopeDeviceProvider\`; the offline / connecting notice \`SettingsScopeBlockedNotice\`.

Invariants:

- Scope key: \`"user"\` = local "User", \`source-user:<sourceServerId>\` = remote device "User", the rest are project keys (\`getWorkspaceKey\`). Sections and form internals use only in-device keys ("User" uniformly \`"user"\`), converted by \`toLocalScopeKey\` / \`toPageScopeKey\`.
- A selected device being offline (per the management snapshot) fails closed: no services are offered, no local fallback, no old snapshot shown; an attachment still in the registry is not used either.
- While an explicit project target is unresolved or awaiting fallback, a loading state shows, never temporarily showing the writable list of user config.
- Late results belong only to the original target: home directory results bind to the service set that started the request and are dropped on device switch or attachment generation change.
- The selected target is one bound set of {authority (remote "User" is \`cacheAuthorityKey\`), path, identity, services}. Pages hand the whole set to the singleton store (MCP, commands); the store's reads, in-flight request keys, late judgment, and writes use only this set, never inferring from the current tab or reading global services. Local "User" has no authority and uses local platform paths like local projects.
- Only when the platform provides \`requestSourceSettingsAttachment\` (desktop) does a remote "User" exist; Web / phone cannot request attachments this way, and a remote tab selects the current remote project by default.
- Closing the user-selected project falls back to the same device's "User"; while the current Host directory has not finished reading, the explicit navigation target is kept, never treating a loading empty list as project-closed. When the project the default key points at has not appeared in the directory table, resolution follows only the fallback target without rewriting the selection.
- A form belongs to the device that opened it (owner at device level: \`"local"\` for local, \`device.id\` for remote; \`missing\` frames judge by the device of \`fallbackKey\`). Switching "User"/project within one device and recovering after device offline both keep the form; when the owner is not the current device it is cleared during render (no effect), not carried to the new device.
