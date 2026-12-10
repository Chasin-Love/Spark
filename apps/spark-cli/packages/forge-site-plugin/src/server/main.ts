import { existsSync } from "node:fs";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveRuntimeSparkEndpointOrigin } from "@spark/shared/forgeEndpoint";
import { createSitesApi } from "./api.ts";
import { createSitesServer } from "./server.ts";

const REQUEST_TIMEOUT_MS = 15_000;

// The official plugin host starts via the exported main; connecting directly on import would make the host judge it an invalid entry.
export async function main(): Promise<void> {
  // The host configures the network egress for child processes via HTTP(S)_PROXY / NO_PROXY; the built-in fetch does not read them by default, so turn it on explicitly.
  // This API exists only since Node 24.14 (the Node built into desktop already satisfies it), and @types/node 24.12 does not declare it yet.
  (
    http as typeof http & { setGlobalProxyFromEnv?: () => void }
  ).setGlobalProxyFromEnv?.();
  const dist = dirname(fileURLToPath(import.meta.url));
  const pluginRoot = join(dist, "..");
  const manifest = JSON.parse(
    await readFile(
      // LEGACY COMPAT: pre-rename plugin trees still carry the old marker directory.
      [".spark-plugin", ".forge-plugin"]
        .map((marker) => join(pluginRoot, marker, "plugin.json"))
        .find((candidate) => existsSync(candidate)) ?? join(pluginRoot, ".spark-plugin", "plugin.json"),
      "utf8",
    ),
  ) as { version: string };

  const server = createSitesServer({
    version: manifest.version,
    // Same rule as the host uses when verifying the official MCP target; when the target does not match, the host does not give the identity header.
    api: createSitesApi({
      origin: resolveRuntimeSparkEndpointOrigin(process.env),
      // The panel is available only on desktop, and desktop always sets it; the plugin's own version is not the Spark version, so do not use it as a substitute.
      appVersion: process.env.SPARK_APP_VERSION?.trim() ?? "",
      fetch: globalThis.fetch,
      timeoutMs: REQUEST_TIMEOUT_MS,
    }),
    panelPath: join(dist, "ui", "panel.html"),
    commandsDir: join(pluginRoot, "commands"),
  });

  let stopping = false;
  const close = () => {
    if (stopping) return;
    stopping = true;
    void server.close();
  };
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  process.stdin.once("end", close);
  await server.connect(new StdioServerTransport());
}

// Keep the usage of starting directly as a standalone Node process.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
