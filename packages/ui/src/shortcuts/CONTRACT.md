# shortcuts

The shortcut kernel (\`docs/desktop/shortcut-settings-spec.md\`): command ID -> effective binding -> keyboard event matching. Only this module and \`@spark/shared\`'s \`shortcutCommands.ts\` know key positions; all other code knows only command IDs.

- \`bindings.ts\`: matching, recording, the effective table \`resolveEffectiveShortcutBindings\`, the physical equivalence measure \`canonicalShortcutBindingKey\`.
- \`conflicts.ts\`: reserved keys, occupancy detection, steal-binding and split-row builders.
- \`label.ts\`: platform display of binding strings. \`useShortcutBindings.ts\`: the React bridge, data from \`useSettings\`.
- \`composerShortcuts.ts\`: composer-scope key resolution.

Invariants:

- The effective table derives only from command-table defaults and \`shortcutBindings\` overrides, never writing to disk. An explicit empty array = unassigned, no fallback to default; fallback to default happens only when everything is invalid.
- Default keys yield to explicit overrides: for window-channel commands without an override, default keys physically equivalent to another same-scope command's explicit override are removed. The menu channel does not yield, consistent with main-side \`resolveMenuAccelerator\`.
- Physical equivalence has the single measure \`canonicalShortcutBindingKey\`, shared by conflict detection, yielding, and key search.
- The matching side filters IME composition and long-press repeat; recording state is broadcast by \`setShortcutRecordingActive\` to short-circuit all dispatchers.
