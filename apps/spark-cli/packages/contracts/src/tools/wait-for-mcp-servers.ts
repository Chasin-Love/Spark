// ============================================================
// WaitForMcpServers Tool - wait for MCP servers still connecting
// ============================================================
//
// With ToolSearch off there is no connecting announcement; the model waits on still-connecting servers through this tool.
// The input schema and description are fixed bytes (the tools section enters the cache prefix); rules in docs/mcp-async-tool-catalog-cache.md.

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const WAIT_FOR_MCP_SERVERS_TOOL_NAME = "WaitForMcpServers";

export const WaitForMcpServersInputSchema = z.object({
  servers: z
    .array(z.string())
    .optional()
    .describe("Server names to wait for (default: all pending)"),
});

export type WaitForMcpServersInput = z.infer<typeof WaitForMcpServersInputSchema>;

export const WaitForMcpServersInputJsonSchema = toToolJsonSchema(WaitForMcpServersInputSchema);

export const WaitForMcpServersOutputSchema = z
  .object({
    ready: z.boolean(),
    connected: z.array(z.string()),
    failed: z.array(z.string()),
    stillPending: z.array(z.string()),
    needsAuth: z.array(z.string()),
    disabled: z.array(z.string()),
    unknown: z.array(z.string()),
    /** The provider is_error follows the result isError; the result text goes to the model as usual while not ready. */
    isError: z.boolean(),
  })
  .strict();

export type WaitForMcpServersOutput = z.infer<typeof WaitForMcpServersOutputSchema>;

export const WaitForMcpServersOutputJsonSchema = toToolJsonSchema(WaitForMcpServersOutputSchema);
