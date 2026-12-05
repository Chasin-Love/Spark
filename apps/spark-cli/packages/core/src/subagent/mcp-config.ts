import type { McpServerConfig, McpServerStatus } from "@spark/contracts";
import { matchesModelVisibleMcpServerName, toModelVisibleMcpNamePart } from "../mcp/name.js";

export interface ParsedAgentMcpServers {
  invalidServerNames: string[];
  missingServerNames: string[];
  scopedServers: Record<string, McpServerConfig>;
}

export function parseAgentMcpServers(
  mcpServers: readonly unknown[] | undefined,
  configuredServers: Record<string, McpServerConfig>,
): ParsedAgentMcpServers {
  const invalidServerNames: string[] = [];
  const missingServerNames: string[] = [];
  const scopedServers: Record<string, McpServerConfig> = {};
  for (const spec of mcpServers ?? []) {
    if (typeof spec === "string" && spec.trim().length > 0) {
      const serverName = spec.trim();
      const config = configuredServers[serverName];
      if (!config) {
        missingServerNames.push(serverName);
      } else if (!isMcpServerConfig(config)) {
        invalidServerNames.push(serverName);
      } else {
        scopedServers[serverName] = config;
      }
      continue;
    }
    if (!isRecord(spec)) continue;
    for (const [serverName, config] of Object.entries(spec)) {
      const normalizedServerName = serverName.trim();
      if (normalizedServerName.length === 0) continue;
      // Inline declarations come from the Agent document, and must not forge a Host source to bypass workspace MCP trust; named references keep their authoritative source.
      if (!isMcpServerConfig(config) || "source" in config || "official" in config) {
        invalidServerNames.push(normalizedServerName);
        continue;
      }
      scopedServers[normalizedServerName] = config;
    }
  }
  return { invalidServerNames, missingServerNames, scopedServers };
}

export function matchesRequiredMcpServer(
  requiredName: string,
  statuses: Record<string, McpServerStatus>,
): boolean {
  if (requiredName === "*") {
    return Object.values(statuses).some((status) => status.status === "connected");
  }
  const expected = requiredName.toLowerCase();
  return Object.entries(statuses).some(
    ([serverName, status]) =>
      status.status === "connected" &&
      // The MCP tool name normalizes plugin:android-emulator:android-emulator
      // into plugin_android-emulator_android-emulator; the required-server check
      // must use the same model-visible naming rule, otherwise a connected plugin MCP would be misjudged as missing.
      matchesModelVisibleMcpServerName(expected, serverName),
  );
}

export function matchesScopedMcpServer(
  requiredName: string,
  scopedServers: Record<string, McpServerConfig>,
): boolean {
  const serverNames = Object.keys(scopedServers);
  if (requiredName === "*") return serverNames.length > 0;
  return serverNames.some((serverName) =>
    matchesModelVisibleMcpServerName(requiredName, serverName),
  );
}

export function extractRequiredMcpServerNames(allowedTools: readonly string[]): string[] {
  const names = new Set<string>();
  for (const tool of allowedTools) {
    const requiredName = extractRequiredMcpServerName(tool);
    if (requiredName) names.add(requiredName);
  }
  return [...names];
}

/**
 * The servers referenced by `tools` (`mcp__x__y`, `mcp__x__*`, `mcp__x`), mapped back to config names exactly by model-visible name.
 * It only decides whom to wait for before launch, and `mcp__*` / `mcp` point to no specific server. It cannot reuse
 * matchesModelVisibleMcpServerName: it matches by substring, and `mcp__git__x` would wait for both github and gitlab.
 */
export function resolveReferencedMcpServerNames(
  allowedTools: readonly string[],
  configuredServerNames: readonly string[],
): string[] {
  const expected = new Set(
    extractRequiredMcpServerNames(allowedTools)
      .filter((name) => name !== "*")
      .map((name) => name.toLowerCase()),
  );
  if (expected.size === 0) return [];
  return configuredServerNames.filter(
    (serverName) =>
      expected.has(serverName.trim().toLowerCase()) ||
      expected.has(toModelVisibleMcpNamePart(serverName).toLowerCase()),
  );
}

function extractRequiredMcpServerName(tool: string): string | undefined {
  const trimmed = tool.trim();
  if (trimmed === "mcp__*" || trimmed === "mcp") return "*";
  if (!trimmed.startsWith("mcp__")) return undefined;
  const [, serverName] = trimmed.split("__");
  return serverName && serverName.length > 0 ? serverName : undefined;
}

function isMcpServerConfig(value: unknown): value is McpServerConfig {
  if (!isRecord(value)) return false;
  if (value.type === "stdio") return typeof value.command === "string";
  if (value.type === "http" || value.type === "sse") return typeof value.url === "string";
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
