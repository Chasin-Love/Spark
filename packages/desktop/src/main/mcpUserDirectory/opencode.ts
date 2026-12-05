/**
 * MCP user directory module - OpenCode format conversion
 */

import type { McpServerConfig } from "@spark/shared";
import type { OpenCodeMcpServerConfig } from "./types.js";

/**
 * Convert the OpenCode config format to standard McpServerConfig
 * OpenCode format: { type: "local", command: ["npx", "-y", "server"], env: {...} }
 * Standard format: { command: "npx", args: ["-y", "server"], env: {...} }
 */
export function convertOpenCodeToStandard(config: OpenCodeMcpServerConfig): McpServerConfig {
  const result: McpServerConfig = {};

  if (config.type === "local" && config.command && config.command.length > 0) {
    // The command array's first element is the command itself
    result.command = config.command[0];
    // The remaining elements are the arguments
    if (config.command.length > 1) {
      result.args = config.command.slice(1);
    }
  } else if (config.type === "remote" && config.url) {
    result.type = "http";
    result.url = config.url;
  }

  if (config.env) {
    result.env = config.env;
  }
  if (config.headers) {
    result.headers = config.headers;
  }

  return result;
}

/**
 * Convert standard McpServerConfig to the OpenCode config format
 */
export function convertStandardToOpenCode(config: McpServerConfig): OpenCodeMcpServerConfig {
  const result: OpenCodeMcpServerConfig = {
    type: config.url ? "remote" : "local",
  };

  if (result.type === "local") {
    // Merge command and args into one array
    const commandParts: string[] = [];
    if (config.command) {
      commandParts.push(config.command);
    }
    if (config.args && config.args.length > 0) {
      commandParts.push(...config.args);
    }
    if (commandParts.length > 0) {
      result.command = commandParts;
    }
  } else {
    if (config.url) {
      result.url = config.url;
    }
  }

  if (config.env) {
    result.env = config.env;
  }
  if (config.headers) {
    result.headers = config.headers;
  }

  return result;
}

/**
 * Check whether a config is in OpenCode format
 */
export function isOpenCodeFormat(config: McpServerConfig): boolean {
  return "type" in config || Array.isArray((config as unknown as OpenCodeMcpServerConfig).command);
}
