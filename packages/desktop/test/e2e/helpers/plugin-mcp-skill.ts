// Plugin MCP skill lifecycle e2e helper.
// Used only in conversation-session/manual-review/pending/conversation-session-plugin-mcp-skill-*.test.ts
// specs; before wdio starts, the seedE2EStartupState stage lands the corresponding
// plugin install record into <E2E_HOME>/.spark/cli/plugins/ and patches the cli config.
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Fix reason: on Windows URL.pathname is `/C:/...`, which after resolve becomes `C:\C:\...`,
// inconsistent with the real plugin path wdio writes into the workspace config; fileURLToPath must convert it to a native path.
const FIXTURES_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "plugin-mcp-skill",
);
const PLUGIN_ROOT = join(FIXTURES_ROOT, "e2e-plugin-mcp-ping");

export const PLUGIN_MCP_FIXTURE_DIR = FIXTURES_ROOT;
export const PLUGIN_MCP_PLUGIN_ROOT = PLUGIN_ROOT;
export const PLUGIN_MCP_PLUGIN_ID = "e2e-plugin-mcp-ping@e2e-fixture";
// Bugfix: when the agent adapter injects MCP tools, it rewrites the namespaced server name (`plugin:<name>:<server>`)
// into `mcp__plugin_<name>_<server>__<tool>`, which fits model API tool name constraints; that is the name actually sent to the model.
// See `apps/spark-cli/packages/adapters/src/mcp/descriptor.ts` and
// `apps/spark-cli/packages/adapters/src/mcp/index.ts:normalizeMcpToolDescriptor`。
export const PLUGIN_MCP_TOOL_NAME = "mcp__plugin_e2e-plugin-mcp-ping_ping__ping";
export const PLUGIN_MCP_MARKER_PREFIX = "E2E_PLUGIN_MCP_PING";
const TITLE_REQUEST_MARKER = "Generate a concise title";

/**
 * Read the request records captured by upstream replay, walk the tools array, and assert whether the given tool name is registered.
 * Strong evidence: only when the plugin MCP server is really listTools'd does the agent add
 * `mcp__plugin_e2e-plugin-mcp-ping_ping__ping` into `body.tools[]` and send it to the model.
 */
export function captureArtifactAdvertisesToolName(requestJson: unknown, toolName: string): boolean {
  if (!requestJson || typeof requestJson !== "object") return false;
  const tools = (requestJson as { tools?: unknown }).tools;
  if (!Array.isArray(tools)) return false;
  return tools.some(
    (tool) =>
      tool !== null && typeof tool === "object" && (tool as { name?: unknown }).name === toolName,
  );
}

/**
 * Find the last capture request containing marker, exporting requestJson for the caller to keep asserting.
 * One step further than `countUpstreamRequests`: returns the record, making the tools array readable.
 */
export async function findUpstreamRequestContaining(
  marker: string,
  timeoutMs = 30000,
  options?: { advertisedToolName?: string },
): Promise<{ method: string; path: string; requestJson: unknown } | null> {
  const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH?.trim();
  if (!capturePath) return null;
  const deadline = Date.now() + timeoutMs;
  let latest: { method: string; path: string; requestJson: unknown } | null = null;
  while (Date.now() < deadline) {
    const artifact = await readCaptureArtifact(capturePath);
    if (artifact) {
      for (const record of artifact.records) {
        if (
          containsText(record.requestJson, marker) &&
          !containsText(record.requestJson, TITLE_REQUEST_MARKER) &&
          (!options?.advertisedToolName ||
            captureArtifactAdvertisesToolName(record.requestJson, options.advertisedToolName))
        ) {
          latest = {
            method: record.method,
            path: record.path,
            requestJson: record.requestJson,
          };
        }
      }
    }
    // Fix reason: the same first-send prompt concurrently triggers the main request and the title request, both containing marker,
    // but only the main request carries MCP tools and plugin runtime content. The title request (system is Generate a concise title)
    // is excluded across the board; the main request must land on disk first, otherwise the title request may be taken first and later assertions read no plugin content.
    if (latest) return latest;
    await sleep(250);
  }
  return latest;
}

async function readCaptureArtifact(capturePath: string): Promise<{
  records: Array<{ method: string; path: string; requestJson: unknown }>;
} | null> {
  try {
    const raw = await readFile(capturePath, "utf-8");
    const parsed = JSON.parse(raw) as {
      records?: Array<{ method: string; path: string; requestJson?: unknown }>;
    };
    if (!parsed || !Array.isArray(parsed.records)) return null;
    return {
      records: parsed.records.map((record) => ({
        method: record.method,
        path: record.path,
        requestJson: record.requestJson ?? null,
      })),
    };
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: string }).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function containsText(value: unknown, expected: string): boolean {
  if (typeof value === "string") return value.includes(expected);
  if (Array.isArray(value)) return value.some((item) => containsText(item, expected));
  if (!value || typeof value !== "object") return false;
  return Object.values(value).some((child) => containsText(child, expected));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
