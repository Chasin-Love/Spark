/**
 * The module manifest of extension-host-protocol (an architecture-governance managed module).
 * Domain layer: pure schemas, types and pure functions shared by the extension process, Window Host and Renderer, depending on no process.
 */
export const extensionHostProtocolModule = {
  id: "extension-host-protocol",
  requires: ["context-composition", "plugin-host-queries", "session-control", "shared"],
  provides: ["extension-host-protocol"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
