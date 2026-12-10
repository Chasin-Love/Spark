import type { ToolRegistry } from "../registry.js";
import { readTopicResourceToolEntry } from "../handlers/read-topic-resource.js";
import type { ReadTopicResourceInput } from "./contract.js";

/** Registers only in runtimes with topicResourcePort injected; the resource index object passes through as input unchanged. */
export function exampleReadTopicResource(
  registry: Pick<ToolRegistry, "register">,
): ReadTopicResourceInput {
  registry.register(readTopicResourceToolEntry);
  return { inputId: "input-a", messageId: "om_archive", index: 0 };
}
