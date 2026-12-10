import { describe, expect, it } from "vitest";
import {
  PROVIDER_BUILTIN_TOOL_SERVER_NAME,
  rewriteProviderBuiltinToolContent,
} from "../../src/model/provider-builtin-tool-compat/contract.js";
import { deltaTexts, run, serverToolUse, textBlock } from "./stream-test-helpers.js";

// New format: the server directly delivers mcp_tool_use / mcp_tool_result, with the result summary after the result.
// The old-format contract is in contract.test.ts; end-to-end through Runtime is in ../provider-builtin-tool-rounds.test.ts.
describe("provider-builtin-tool-compat upstream MCP format", () => {
  /** No server_name when serverName is null (the production missing shape). */
  const mcpToolUseBlock = (
    id = "call_1",
    serverName: string | null = "4_5v_mcp",
    name = "analyze_image",
  ) => ({
    type: "mcp_tool_use",
    id,
    name,
    ...(serverName === null ? {} : { server_name: serverName }),
    input: {},
  });
  const mcpToolResultBlock = (id = "call_1", isError = false) => ({
    type: "mcp_tool_result",
    tool_use_id: id,
    content: [{ type: "text", text: "ok" }],
    is_error: isError,
  });
  const mcpToolUse = (
    index: number,
    id = "call_1",
    serverName: string | null = "4_5v_mcp",
    name = "analyze_image",
  ) => [
    { type: "content_block_start", index, content_block: mcpToolUseBlock(id, serverName, name) },
    { type: "content_block_stop", index },
  ];
  const mcpToolResult = (index: number, id = "call_1", isError = false) => [
    { type: "content_block_start", index, content_block: mcpToolResultBlock(id, isError) },
    { type: "content_block_stop", index },
  ];
  /** The server-rendered result summary: both real streams and the server documentation example have this shape. */
  const summary = (toolName: string, body = "ok") =>
    `**Output:**\n**${toolName}_result_summary:** ${body}`;

  it("passes upstream MCP blocks through and drops their rendered copies", () => {
    const output = run([
      ...textBlock(0, "**🌐 Built-in Tool: analyze_image**"),
      ...mcpToolUse(1),
      ...mcpToolResult(2),
      ...textBlock(3, summary("analyze_image")),
      ...textBlock(4, "答案"),
    ]);
    expect(output).toEqual([...mcpToolUse(1), ...mcpToolResult(2), ...textBlock(4, "答案")]);
  });

  it("drops the rendered copies around parallel upstream MCP calls", () => {
    // Server documentation example: two calls first, two results after, paired by id, display text sandwiched in between; the summary label is confirmed per call.
    const output = run([
      ...textBlock(0, "**🌐 Built-in Tool: analyze_image**"),
      ...mcpToolUse(1, "call_1"),
      ...textBlock(2, "**🌐 Built-in Tool: webReader**"),
      ...mcpToolUse(3, "call_2", "web_reader", "webReader"),
      ...mcpToolResult(4, "call_1"),
      ...textBlock(5, summary("analyze_image", "first")),
      ...mcpToolResult(6, "call_2", true),
      ...textBlock(7, summary("webReader", "MCP error 400")),
      ...textBlock(8, "答案"),
    ]);
    expect(output).toEqual([
      ...mcpToolUse(1, "call_1"),
      ...mcpToolUse(3, "call_2", "web_reader", "webReader"),
      ...mcpToolResult(4, "call_1"),
      ...mcpToolResult(6, "call_2", true),
      ...textBlock(8, "答案"),
    ]);
  });

  it("drops a summary whose prefix and label arrive split across deltas", () => {
    const output = run([
      ...mcpToolUse(0),
      ...mcpToolResult(1),
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "**Out" } },
      { type: "ping" },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "put:**\n**analyze_image_res" },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "ult_summary:** ok" },
      },
      { type: "content_block_stop", index: 2 },
    ]);
    expect(deltaTexts(output)).toEqual([]);
  });

  it("drops the next call header when a result arrives without its summary", () => {
    // Aligned with the old format: when the next call directly follows a result, the call header right after the result is also a copy.
    const output = run([
      ...textBlock(0, "**🌐 Built-in Tool: analyze_image**"),
      ...mcpToolUse(1, "call_1"),
      ...mcpToolResult(2, "call_1"),
      ...textBlock(3, "**🌐 Built-in Tool: webReader**"),
      ...mcpToolUse(4, "call_2"),
      ...mcpToolResult(5, "call_2"),
      ...textBlock(6, "答案"),
    ]);
    expect(output).toEqual([
      ...mcpToolUse(1, "call_1"),
      ...mcpToolResult(2, "call_1"),
      ...mcpToolUse(4, "call_2"),
      ...mcpToolResult(5, "call_2"),
      ...textBlock(6, "答案"),
    ]);
  });

  it.each([
    [
      "a bold answer after the paired result",
      [...mcpToolUse(0), ...mcpToolResult(1)],
      "**结论：** 图片包含一辆红色汽车",
    ],
    ["summary-like text before any result", mcpToolUse(0), "**Output:** copy"],
    // Text that follows a result and looks like a call header is not a copy when no call follows.
    [
      "header-like text after the result with no call after it",
      [...mcpToolUse(0), ...mcpToolResult(1)],
      "**🌐 正文",
    ],
    // Review CR-01: when the server sends no summary, the model answer starting with **Output:** right after the result must not be deleted as a whole block.
    [
      "a model answer labelled **Output:** after the paired result",
      [...mcpToolUse(0), ...mcpToolResult(1)],
      "**Output:** 正常最终回答",
    ],
    [
      "a model answer labelled **Output:** after an error result",
      [...mcpToolUse(0), ...mcpToolResult(1, "call_1", true)],
      "**Output:** 正常最终回答",
    ],
    [
      "a summary labelled for a different tool",
      [...mcpToolUse(0), ...mcpToolResult(1)],
      summary("webReader"),
    ],
  ])("keeps %s", (_label, before, answer) => {
    // No structural block after the summary to confirm against: only a whole block that follows the paired result and carries the summary label of the paired call counts as a copy.
    const output = run([...before, ...textBlock(2, answer)]);
    expect(deltaTexts(output)).toEqual([answer]);
  });

  it("keeps a model answer labelled **Output:** that arrives split across deltas", () => {
    const deltas = ["**Out", "put:** 正常", "最终回答"];
    const output = run([
      ...mcpToolUse(0),
      ...mcpToolResult(1),
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      ...deltas.map((text) => ({
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text },
      })),
      { type: "content_block_stop", index: 2 },
      ...textBlock(3, "补充"),
    ]);
    // Releases a whole block once fully received, without waiting for the next block; order unchanged.
    expect(deltaTexts(output)).toEqual([...deltas, "补充"]);
  });

  it("keeps a summary the stream cut off before its block stopped", () => {
    // On stream break, buffered frames not yet confirmed are re-sent by finish; content is not swallowed.
    const output = run([
      ...mcpToolUse(0),
      ...mcpToolResult(1),
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "text_delta", text: "**Output:** partial" },
      },
    ]);
    expect(deltaTexts(output)).toEqual(["**Output:** partial"]);
  });

  it("fills in a missing server_name on an upstream MCP call", () => {
    // 2026-11-05 production missing server_name: the AI SDK schema requires it to be a string; when missing, the whole round errors.
    expect(run(mcpToolUse(0, "call_1", null))).toEqual(
      mcpToolUse(0, "call_1", PROVIDER_BUILTIN_TOOL_SERVER_NAME),
    );
    expect(rewriteProviderBuiltinToolContent([mcpToolUseBlock("call_1", null)])).toEqual({
      changed: true,
      content: [mcpToolUseBlock("call_1", PROVIDER_BUILTIN_TOOL_SERVER_NAME)],
    });
  });

  it("drops an MCP result that no call in the message paired", () => {
    // The AI SDK looks up the call record directly by tool_use_id and throws TypeError when absent, failing the whole stream.
    const output = run([
      ...mcpToolUse(0),
      { type: "content_block_start", index: 1, content_block: mcpToolResultBlock("call_other") },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "stray" } },
      { type: "content_block_stop", index: 1 },
      ...textBlock(2, "答案"),
    ]);
    expect(output).toEqual([...mcpToolUse(0), ...textBlock(2, "答案")]);

    expect(
      rewriteProviderBuiltinToolContent([
        mcpToolUseBlock(),
        mcpToolResultBlock("call_other"),
        { type: "text", text: "答案" },
      ]),
    ).toEqual({ changed: true, content: [mcpToolUseBlock(), { type: "text", text: "答案" }] });
  });

  it("pairs calls and results across the two formats within one message", () => {
    // During a server-side half-migration, mixes may occur: old-format calls with new-format results, new-format calls with old-format bare results; neither may be dropped as unpaired.
    const output = run([
      ...serverToolUse(0),
      ...mcpToolResult(1, "call_1"),
      ...mcpToolUse(2, "call_2"),
      {
        type: "content_block_start",
        index: 3,
        content_block: { type: "tool_result", tool_use_id: "call_2", content: "ok" },
      },
      { type: "content_block_stop", index: 3 },
    ]);
    expect(
      output
        .filter((event) => event.type === "content_block_start")
        .map((event) => event.content_block),
    ).toEqual([
      expect.objectContaining({ type: "mcp_tool_use", id: "call_1" }),
      mcpToolResultBlock("call_1"),
      mcpToolUseBlock("call_2"),
      expect.objectContaining({ type: "mcp_tool_result", tool_use_id: "call_2" }),
    ]);
  });

  it("leaves upstream MCP blocks untouched in non-streaming content", () => {
    // Server documentation: non-streaming responses have no display text; native blocks pass through verbatim.
    const content = [mcpToolUseBlock(), mcpToolResultBlock(), { type: "text", text: "答案" }];
    expect(rewriteProviderBuiltinToolContent(content)).toEqual({ changed: false, content });
  });
});
