// Importing from the @spark/core root barrel makes esbuild trace Agent/tool modules with top-level side effects,
// packing the Bash registry, subagent and runtime together into the official plugin. The Browser release may only depend on narrow subpaths.
import { setupBrowserRuntime as setupCoreBrowserRuntime } from "@spark/core/browser-client";
import { readNodeReplBrowserRuntimeBridge } from "@spark/node-repl-host/runtime-bridge";

export async function setupBrowserRuntime(input: {
  globals: Record<PropertyKey, unknown>;
}): Promise<void> {
  const bridge = readNodeReplBrowserRuntimeBridge(input.globals);
  bridge.assertAvailable();
  setupCoreBrowserRuntime({
    globals: input.globals as Record<string, unknown>,
    transport: bridge,
    documentationRoot: bridge.documentationRoot,
    assertAvailable: bridge.assertAvailable,
  });
}
