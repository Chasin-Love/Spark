/**
 * The channel-reply-tool module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const channelReplyToolModule = {
  id: "channel-reply-tool",
  requires: ["shared", "spark-cli"],
  provides: ["channel-reply-tool"],
  publicEntrypoints: ["../handlers/reply-to-channel.ts", "contract.ts"],
} as const;
