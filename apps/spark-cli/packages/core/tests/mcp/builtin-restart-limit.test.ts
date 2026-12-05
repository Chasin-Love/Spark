import { expect, it } from "vitest";
// A built-in server exceeds the automatic restart limit: the catalog the adapter keeps is still in the view, and the next execution admission reconnects.
import type { McpServerToolSnapshot } from "@spark/contracts";
import type { AgentRuntimeInternal } from "../../src/runtime/internal.js";
import { createRuntime, mcpStatus, stdioServer, tool } from "../mcp-runtime-fixture.js";

function readTools(snapshot: Record<string, McpServerToolSnapshot>): string[] {
  const { runtime } = createRuntime({
    label: "builtin-restart-limit",
    snapshot,
    servers: { node_repl: stdioServer() },
  });
  try {
    return (runtime as unknown as AgentRuntimeInternal)
      .mcpSession!.read()
      .tools.map((item) => item.toolName);
  } finally {
    runtime.beginShutdown();
  }
}

it("keeps the catalog the adapter retained after an unexpected disconnect", () => {
  // Before the fix the view listed only tools of connected/connecting and needs-auth: after the restart limit was exceeded the tools left the view,
  // the model no longer called them, and the reconnect at execution admission could never be reached.
  expect(
    readTools({
      node_repl: {
        status: mcpStatus("failed", { failureKind: "unexpected_disconnect" }),
        tools: [tool("node_repl", "js")],
        toolsVersion: "1",
      },
    }),
  ).toEqual(["js"]);
});

it("does not list stale tools of an explicitly disconnected server", () => {
  expect(
    readTools({
      node_repl: { status: mcpStatus("disconnected"), tools: [tool("node_repl", "js")] },
    }),
  ).toEqual([]);
});
