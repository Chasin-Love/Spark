/**
 * The topic-resource-tool module manifest (an architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const topicResourceToolModule = {
  id: "topic-resource-tool",
  requires: ["shared", "spark-cli"],
  provides: ["topic-resource-tool"],
  publicEntrypoints: ["../handlers/read-topic-resource.ts", "contract.ts"],
} as const;
