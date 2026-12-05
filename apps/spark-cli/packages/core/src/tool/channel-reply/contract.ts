import type { ToolEntry } from "../types.js";
export { channelReplyPartsSchema, channelReplyResultSchema } from "@spark/shared";

/** Reuses the original tool entry; execution input binding, sending, cancellation and errors stay with the handler and Host ports.*/
export type ChannelReplyTool = ToolEntry;
