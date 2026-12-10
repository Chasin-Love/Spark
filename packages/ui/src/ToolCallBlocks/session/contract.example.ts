import { isSessionToolName, SessionToolCallBlock } from "@/ToolCallBlocks/session/contract.js";
/** The registry picks session presentation only for four exact tool names; other tools keep the original dispatch. */
export function sessionRendererExample(toolName: string) {
  return isSessionToolName(toolName) ? SessionToolCallBlock : undefined;
}
