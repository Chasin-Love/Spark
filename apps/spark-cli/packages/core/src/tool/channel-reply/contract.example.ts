import type { ToolRegistry } from "../registry.js";
import type { ChannelReplyTool } from "./contract.js";

/** Registers only existing ToolEntrys; actual sending still goes through the public tool execution chain.*/
export function exampleChannelReplyTool(
  registry: Pick<ToolRegistry, "register">,
  entry: ChannelReplyTool,
): void {
  registry.register(entry);
}
