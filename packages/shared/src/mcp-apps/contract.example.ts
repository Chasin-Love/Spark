import type { McpToolUiDescriptor, PluginSandboxHandle } from "./contract.js";
import {
  MCP_APPS_CSP_RELAXATION_META_KEY,
  MCP_APPS_SET_WIDGET_STATE_METHOD,
  PLUGIN_SANDBOX_PORT_NAME,
  buildMcpAppsClientCapabilities,
  buildMcpAppsCspExperimentalCapability,
} from "./contract.js";

/** The description a tool `_meta` with a UI resource should get after normalization. */
export const exampleToolUiDescriptor: McpToolUiDescriptor = {
  resourceUri: "ui://example-plugin/widget.html",
  visibility: ["model", "app"],
  preferredDisplayMode: "inline",
  csp: { connectDomains: ["https://api.example.com"], resourceDomains: [] },
  prefersBorder: true,
};

/** The handle main returns to the renderer after successful registration; the partition is derived from the server identity, and pages of the same server share it. */
export const exampleSandboxHandle: PluginSandboxHandle = {
  instance: {
    runtimeId: "test-agent",
    generation: 1,
    token: "test-token",
    appIdentity: "a".repeat(64),
  },
  sandboxId: "sb-01",
  initId: 1,
  shellUrl: "spark-sandbox://shell-sb-01/",
  partition: "persist:plugin-sandbox-v1-0123456789abcdef",
  // Fill in all resource-level fields a handle can carry: contract.test uses it to pass the host's strict reply schema, and a field left unsynced fails here.
  resourceMeta: {
    prefersBorder: true,
    heightHint: 320,
    minFrameHeight: 120,
    showInline: false,
    backgroundRetention: true,
    permissions: ["clipboardWrite"],
  },
};

/** The ui extension capability the agent announces when doing `initialize` with an MCP server. */
export const exampleClientCapabilities = buildMcpAppsClientCapabilities();
/** The CSP relaxation keys the host announces in hostCapabilities.experimental. */
export const exampleCspExperimental = buildMcpAppsCspExperimentalCapability();
/** The form of relaxations declared in the resource-level `_meta`. */
export const exampleResourceMetaWithRelaxations = {
  ui: { csp: { connectDomains: ["https://api.example.com"] } },
  [MCP_APPS_CSP_RELAXATION_META_KEY]: { unsafeEval: true },
};
export const exampleSetWidgetStateMethod = MCP_APPS_SET_WIDGET_STATE_METHOD;
export const examplePortName = PLUGIN_SANDBOX_PORT_NAME;
