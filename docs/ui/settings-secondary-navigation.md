# Settings Secondary Page Back Navigation

## Contract

- Settings secondary pages uniformly use `SettingsBackButton`, fixed at `size="lg"` (32px high), with a 16px `ArrowLeft` on the left.
- The component is fixed to `variant="ghost"`; business pages must not override `size` or `variant`, and must not add back-button-specific colors, spacing or hover styles.
- Covers the Memory, Plugins, Commands, Hooks, SubAgents and MCP secondary pages.
- Copy comes from each business module's i18n resources, unified as "返回" in Chinese and "Back" in English; the component does not concatenate business names like project, memory or commands.
- The top-level "返回工作区" ("back to workspace"), list pagination and in-form step navigation are not secondary page back navigation.
- The "上一步" ("previous step") in the automation, idle-task and model purchase flows and the "返回" ("back") in model upgrade plans are out of scope this time and keep their own implementations.
