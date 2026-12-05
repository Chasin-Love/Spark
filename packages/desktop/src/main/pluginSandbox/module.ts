/**
 * The plugin-sandbox module manifest (an architecture-governance managed module).
 * The Electron adaptation layer: the `zcode-sandbox://` scheme, the sandbox registry, CSP generation, guest policy, user-gesture proxy,
 * the Host registration adapter, host/guest preloads, the trusted relay shell and the page-side window.zcode alias (a thin wrapper over the official App).
 */
export const pluginSandboxModule = {
  id: "plugin-sandbox",
  requires: ["desktop", "shared", "mcp-apps-protocol", "gen-ui-protocol"],
  provides: ["plugin-sandbox-registry", "plugin-sandbox-platform"],
  publicEntrypoints: ["index.ts", "contract.ts", "aliasRuntime.ts", "aliasApi.ts"],
} as const;
