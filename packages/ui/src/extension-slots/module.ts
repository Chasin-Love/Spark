/**
 * extension-slots module manifest (architecture-governance managed module).
 * Renderer: contribution table snapshot store, composer.status slot, launch page "Extensions" section, extension view tabs, screen session report.
 * Layer order: domain → app → adapters → components.
 */
export const extensionSlotsModule = {
  id: "extension-slots",
  requires: [
    "ui",
    "shared",
    "services",
    "plugin-ui",
    "extension-host-protocol",
    "mcp-apps-protocol",
  ],
  provides: ["extension-slots-components"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
