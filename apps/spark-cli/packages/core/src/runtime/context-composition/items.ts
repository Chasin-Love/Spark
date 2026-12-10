// Entries for skills and instruction files (names and metadata sizes). Category sizes follow the announcements' real text in the request; only the detail comes from here.
import { join } from "node:path";
import { normalizedInstructionSources } from "../../context/sections/request-user-context.js";
import { estimateTokens } from "../../context/utils.js";
import {
  formatProjectMemoryIndexContent,
  MEMORY_INDEX_FILE_NAME,
} from "../../memory/index-content.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ContextCompositionNamedSize } from "./classifier.js";

export function collectContextCompositionItems(runtime: AgentRuntimeInternal): {
  skillItems: ContextCompositionNamedSize[];
  instructionItems: ContextCompositionNamedSize[];
} {
  return {
    skillItems: runtime.buildSkillUsageDetails().map((skill) => ({
      name: skill.name,
      chars: skill.chars,
      tokens: skill.tokens,
    })),
    instructionItems: collectInstructionItems(runtime),
  };
}

function collectInstructionItems(runtime: AgentRuntimeInternal): ContextCompositionNamedSize[] {
  const instructions = runtime.contextSourceSnapshot?.userInstructions;
  const items: ContextCompositionNamedSize[] = instructions
    ? normalizedInstructionSources(instructions)
        .filter((source) => source.content.trim().length > 0)
        .map((source) => sizedItem(source.filePath || source.fileName, source.content))
    : [];
  if (runtime.memoryRoot && runtime.memoryIndexContent !== undefined) {
    const formatted = formatProjectMemoryIndexContent(runtime.memoryIndexContent);
    if (formatted)
      items.push(sizedItem(join(runtime.memoryRoot, MEMORY_INDEX_FILE_NAME), formatted));
  }
  return items;
}

function sizedItem(name: string, content: string): ContextCompositionNamedSize {
  return { name, chars: content.length, tokens: estimateTokens(content) };
}
