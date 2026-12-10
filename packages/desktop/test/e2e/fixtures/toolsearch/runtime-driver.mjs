import {
  createSparkApp,
  startProcessProviderRegistryRuntime,
} from "../../../../../../apps/spark-cli/packages/bootstrap/dist/index.js";

// The product currently offers no MCP hot update. This driver is only for Runtime/Adapter HTTP integration tests:
// it injects directory changes without replacing the model adapter, compact, persistence or announcement logic, and does not count as an MCP user-flow E2E.
const providers = await startProcessProviderRegistryRuntime(process.env);
const options = JSON.parse(process.argv[3] ?? "{}");
const recordingTool = "mcp__catalog__lookup";
const recordedRequests = [];
const app = await createSparkApp({
  providerRegistry: providers.runtime.registryService,
  configuredDefaultModelSelection: providers.configuredDefaultModelSelection,
  env: process.env,
  // In-memory events of an ended turn have messages trimmed; evidence is captured as real events arrive, statistics cannot be treated as content afterward.
  eventSink: {
    onSessionEvent(event) {
      if (event.type === "model_request") recordedRequests.push(structuredClone(event.payload));
    },
  },
  runtimeConfig: {
    workingDirectory: process.cwd(),
    toolSearch: { mode: options.mode ?? "native" },
    modelStreaming: process.argv[2] ?? "on",
    titleGeneration: { enabled: false },
    toolAllowlist: [
      "Read",
      "ToolSearch",
      "TaskOutput",
      "TodoRead",
      "DeferredToolCall",
      ...(options.recording ? [recordingTool] : []),
    ],
    ...(options.autoCompact
      ? { compact: { contextWindow: 40000, bufferTokens: 10, summaryReserveTokens: 0 } }
      : {}),
  },
});
// The first user execution initializes the shell and rebuilds the built-in tools; finish that boundary before injecting directory scenarios.
await app.runtime.ensureSessionPersistedForExternalActivity("E2E_TOOLSEARCH_CATALOG_SETUP");
await app.resume();
const registry = app.runtime.getToolRegistry();
const original = new Map(registry.list().map((name) => [name, registry.get(name)]));
process.on("message", async ({ id, command, name, state, prompt }) => {
  try {
    let value;
    if (command === "catalog") {
      if (state === "absent") registry.unregister(name);
      else {
        const entry = original.get(name);
        if (!entry) throw new Error(`Unknown test tool: ${name}`);
        registry.register(
          { ...entry, metadata: { ...entry.metadata, alwaysLoad: state === "resident" } },
          { silentDuplicateWarning: true },
        );
      }
      app.runtime.invalidateToolCache();
    } else if (command === "turn") {
      await app.submitPrompt(prompt);
    } else if (command === "history") {
      value = app.runtime.messageHistory.toRuntimeEntries();
    } else if (command === "records") {
      value = recordedRequests;
    } else if (command === "close") {
      await app.close();
      providers.dispose();
      process.send({ id, value });
      process.disconnect();
      return;
    } else throw new Error(`Unknown driver command: ${command}`);
    process.send({ id, value });
  } catch (error) {
    process.send({ id, error: error.stack ?? String(error) });
  }
});
process.send({ ready: true });
