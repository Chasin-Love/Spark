/**
 * The extensions-service module manifest (an architecture-governance managed module).
 * app layer: the Window Host facade IExtensionsService; the only adapter layer for plugins to access the App (the capability gateway); connects the extension process by generation.
 */
export const extensionsServiceModule = {
  id: "extensions-service",
  requires: [
    "services",
    "shared",
    "rpc",
    "extension-host-protocol",
    "mcp-apps-protocol",
    "plugin-ui-bridge",
    "plugin-host-queries",
    "app-control",
    "session-control",
    "project",
  ],
  provides: ["extensions-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "node.ts"],
} as const;
