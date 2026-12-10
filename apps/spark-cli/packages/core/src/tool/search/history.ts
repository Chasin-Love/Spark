import {
  isToolSearchName,
  toolSearchNameForMode,
  TOOL_SEARCH_NAME,
  LOCAL_TOOL_SEARCH_NAME,
} from "@spark/contracts";
import { renderToolSearchAnnouncement } from "./description.js";
import type { RuntimeMessageEntry, RuntimeMessageMetadata } from "../../agent/message-history.js";
import type {
  CompactBoundaryPayload,
  ModelMessageContentBlock,
  ModelToolContract,
  ResolvedToolSearchMode,
  ToolSearchDelivery,
} from "@spark/contracts";
import {
  createLocalToolDefinitionRenderer,
  localToolsAlreadyLoadedReminder,
  localToolsLoadedReminder,
} from "./local-projection.js";

const NO_NAME_CHANGES = { addedNames: [], removedNames: [], readdedNames: [] } as const;

/**
 * Sole identification of a ToolSearch announcement: either a strict name delta or a loose MCP status.
 * A status-only announcement writes no name delta (older versions re-rendering by three empty arrays would get an empty body and error),
 * so off-hiding, re-render, empty-body filtering, cold restore and status accumulation all read only this judgment.
 */
export function isToolSearchAnnouncementMetadata(
  metadata:
    | Pick<RuntimeMessageMetadata, "toolSearchAnnouncement" | "toolSearchMcpDelta">
    | undefined,
): boolean {
  return Boolean(metadata?.toolSearchAnnouncement || metadata?.toolSearchMcpDelta);
}

export function compactDiscoveryMetadata(
  boundary: Pick<CompactBoundaryPayload, "boundaryId" | "preCompactDiscoveredTools">,
) {
  return {
    boundaryId: boundary.boundaryId,
    preCompactDiscoveredTools: [...(boundary.preCompactDiscoveredTools ?? [])],
  };
}

export function collectToolSearchHistory(entries: readonly RuntimeMessageEntry[]) {
  const discovered = new Set<string>();
  const preCompactDiscoveredTools = new Set<string>();
  for (const entry of entries) {
    for (const name of entry.metadata?.compactBoundary?.preCompactDiscoveredTools ?? []) {
      discovered.add(name);
      preCompactDiscoveredTools.add(name);
    }
    if (entry.kind === "attachment" || entry.message.role !== "tool" || entry.message.isError)
      continue;
    if (!Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content) {
      if (block.type === "tool_reference") discovered.add(block.toolName);
    }
  }
  return { discovered, preCompactDiscoveredTools };
}

export function collectDiscoveredTools(entries: readonly RuntimeMessageEntry[]): Set<string> {
  return collectToolSearchHistory(entries).discovered;
}

export function toolReferenceKey(toolCallId: string, toolName: string): string {
  return JSON.stringify([toolCallId, toolName]);
}

/** History is the sole persistent fact; the index serves only this projection, no second tool catalog stored. */
export function collectToolSearchDelivery(entries: readonly RuntimeMessageEntry[]) {
  const definitions = new Map<string, ToolSearchDelivery["definitions"][number]>();
  const stripped = new Map<string, ToolSearchDelivery["strippedReferences"][number]>();
  for (const entry of entries) {
    if (entry.kind === "attachment") continue;
    for (const definition of entry.toolSearchDelivery?.definitions ?? [])
      definitions.set(definition.tool.name, definition);
    for (const reference of entry.toolSearchDelivery?.strippedReferences ?? [])
      stripped.set(toolReferenceKey(reference.toolCallId, reference.toolName), reference);
  }
  const references = entries.flatMap((entry) => {
    if (
      entry.kind === "attachment" ||
      entry.message.role !== "tool" ||
      entry.message.isError ||
      !Array.isArray(entry.message.content)
    )
      return [];
    return entry.message.content.flatMap((block) =>
      block.type === "tool_reference"
        ? [{ toolCallId: entry.message.toolCallId ?? "", toolName: block.toolName }]
        : [],
    );
  });
  const retained = new Map<string, ToolSearchDelivery["definitions"][number]>();
  for (const reference of references) {
    const definition = definitions.get(reference.toolName);
    if (definition && !stripped.has(toolReferenceKey(reference.toolCallId, reference.toolName)))
      retained.set(reference.toolName, definition);
  }
  return { definitions, stripped, references, retained };
}

/** The revocation surviving compact: only not_configured tools keep declaring in place. */
const COMPACT_KEPT_RETRACTION_CAUSE = "not_configured";

export function compactToolSearchDelivery(
  entries: readonly RuntimeMessageEntry[],
  preserved: readonly RuntimeMessageEntry[],
  isAvailable: (name: string) => boolean = () => true,
): ToolSearchDelivery | undefined {
  const history = collectToolSearchDelivery(entries);
  const tail = collectToolSearchDelivery(preserved);
  const names = new Set(tail.references.map((reference) => reference.toolName));
  const keys = new Set(
    tail.references.map((reference) => toolReferenceKey(reference.toolCallId, reference.toolName)),
  );
  const retracted = new Map<string, string>();
  for (const entry of entries) {
    const delta = entry.metadata?.toolSearchMcpDelta;
    for (const item of delta?.retractedTools ?? []) retracted.set(item.name, item.cause);
    for (const name of delta?.restoredNames ?? []) retracted.delete(name);
  }
  // Standing records that left keep declaring in place across compact, except revoked ones (not_configured is still carried);
  // standing records still in the catalog are not carried, and the first post-compact request records them anew from the live definitions.
  const departedResident = ({ tool, mcp }: ToolSearchDelivery["definitions"][number]) =>
    mcp !== undefined &&
    !history.retained.has(tool.name) &&
    !isAvailable(tool.name) &&
    (retracted.get(tool.name) ?? COMPACT_KEPT_RETRACTION_CAUSE) === COMPACT_KEPT_RETRACTION_CAUSE;
  const definitions = [...history.definitions.values()].filter(
    (definition) => names.has(definition.tool.name) || departedResident(definition),
  );
  const strippedReferences = [...history.stripped]
    .filter(([key]) => keys.has(key))
    .map(([, reference]) => reference);
  return definitions.length || strippedReferences.length
    ? { definitions, strippedReferences }
    : undefined;
}

export function projectToolReferences(
  entries: readonly RuntimeMessageEntry[],
  mode: ResolvedToolSearchMode,
  tools: readonly ModelToolContract[],
  deferred: ReadonlySet<string> = new Set(),
  hideAnnouncements = mode === "off",
  strippedReferences: ReadonlySet<string> = new Set(),
): { entries: RuntimeMessageEntry[]; loadedToolCallIds: ReadonlySet<string> } {
  const catalog = mode === "off" ? undefined : new Map(tools.map((tool) => [tool.name, tool]));
  const searchName = toolSearchNameForMode(mode);
  const searchTool = catalog?.get(searchName);
  if (searchTool) {
    catalog!.set(TOOL_SEARCH_NAME, searchTool);
    catalog!.set(LOCAL_TOOL_SEARCH_NAME, searchTool);
  }
  const renderDefinition = mode === "local" ? createLocalToolDefinitionRenderer() : undefined;
  // Same-batch results not yet seen by the model: they merge into the delivered set only at the next assistant message, so parallel searches do not dedupe each other.
  const visible = mode === "local" ? new Set<string>() : undefined;
  const pending = mode === "local" ? new Set<string>() : undefined;
  const projected: RuntimeMessageEntry[] = [];
  const loadedToolCallIds = new Set<string>();
  for (const originalEntry of entries) {
    let entry = originalEntry;
    if (pending && entry.kind !== "attachment" && entry.message.role === "assistant") {
      for (const name of pending) visible!.add(name);
      pending.clear();
    }
    // The announcement hides only when request mode is off; neither an emptied catalog nor a temporarily unavailable control tool may rewrite an already-sent announcement.
    if (hideAnnouncements && isToolSearchAnnouncementMetadata(entry.metadata)) continue;
    // The same session can switch modes; rename the pair only in the request copy, without polluting the original history or the request being sent.
    if (mode !== "off") {
      if (entry.kind === "attachment") {
        if (isToolSearchAnnouncementMetadata(entry.metadata)) {
          const content = renderToolSearchAnnouncement(
            entry.metadata.toolSearchAnnouncement ?? NO_NAME_CHANGES,
            mode,
            entry.metadata.toolSearchHiddenNames,
            entry.metadata.toolSearchMcpDelta,
          );
          if (content !== entry.content) entry = { ...entry, content };
        }
      } else {
        const message = entry.message;
        const renameResult = isToolSearchName(message.toolName) && message.toolName !== searchName;
        const renameCalls = message.toolCalls?.some(
          (call) => isToolSearchName(call.name) && call.name !== searchName,
        );
        if (renameResult || renameCalls)
          entry = {
            ...entry,
            message: {
              ...message,
              ...(renameResult ? { toolName: searchName } : {}),
              ...(renameCalls
                ? {
                    toolCalls: message.toolCalls!.map((call) =>
                      isToolSearchName(call.name) ? { ...call, name: searchName } : call,
                    ),
                  }
                : {}),
            },
          };
      }
    }
    if (
      entry.kind === "attachment" ||
      entry.message.role !== "tool" ||
      !Array.isArray(entry.message.content)
    ) {
      projected.push(entry);
      continue;
    }
    const original = entry.message.content;
    let content: ModelMessageContentBlock[] | undefined;
    let definitions: string[] | undefined;
    let alreadyLoaded: Set<string> | undefined;
    let newlyLoaded: Set<string> | undefined;
    const successfulSearch = isToolSearchName(entry.message.toolName) && !entry.message.isError;
    for (let index = 0; index < original.length; index++) {
      const block = original[index]!;
      if (block.type !== "tool_reference") {
        if (definitions) {
          content!.push(localDefinitionsBlock(definitions));
          definitions = undefined;
        }
        content?.push(block);
        continue;
      }
      const tool = strippedReferences.has(
        toolReferenceKey(entry.message.toolCallId ?? "", block.toolName),
      )
        ? undefined
        : catalog?.get(block.toolName);
      if (tool && !renderDefinition) {
        // The out-of-result success hint is for Native only; Local already gives loading and calling guidance inside the result.
        if (successfulSearch && entry.message.toolCallId)
          loadedToolCallIds.add(entry.message.toolCallId);
        if (tool.name !== block.toolName) {
          content ??= original.slice(0, index);
          content.push({ ...block, toolName: tool.name });
        } else content?.push(block);
        continue;
      }
      // Copy only when a reference was truly removed/expanded; ordinary results and valid Native references share the original history directly.
      content ??= original.slice(0, index);
      if (tool && renderDefinition) {
        if (successfulSearch && deferred.has(tool.name) && visible!.has(tool.name)) {
          (alreadyLoaded ??= new Set()).add(tool.name);
        } else {
          (definitions ??= []).push(renderDefinition(tool));
          // Standing and compact-promoted tools are still called directly; the wrapped call's first-search guidance must not leak in.
          if (successfulSearch && deferred.has(tool.name))
            (newlyLoaded ??= new Set()).add(tool.name);
        }
        if (successfulSearch) pending!.add(tool.name);
      }
      // A removed reference does not cut a consecutive run, keeping the original "filter first, then expand" merge semantics.
    }
    if (definitions) content!.push(localDefinitionsBlock(definitions));
    if (newlyLoaded)
      content!.push({ type: "text", text: localToolsLoadedReminder([...newlyLoaded]) });
    if (alreadyLoaded)
      content!.push({ type: "text", text: localToolsAlreadyLoadedReminder([...alreadyLoaded]) });
    projected.push(
      content === undefined
        ? entry
        : {
            ...entry,
            message: {
              ...entry.message,
              content: content.length
                ? content
                : [
                    {
                      type: "text",
                      text:
                        mode === "off"
                          ? "[Tool references removed - tool search not enabled]"
                          : "[Tool references removed - tools no longer available]",
                    },
                  ],
            },
          },
    );
  }
  return { entries: projected, loadedToolCallIds };
}

function localDefinitionsBlock(definitions: readonly string[]): ModelMessageContentBlock {
  return { type: "text", text: `<functions>\n${definitions.join("\n")}\n</functions>` };
}

/** An announcement's hidden names are a loose field: cold restore keeps only the strings in the announcement's removedNames, ignoring the rest. */
export function parseToolSearchHiddenNames(
  value: unknown,
  announcement: { removedNames: readonly string[] },
): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const removed = new Set(announcement.removedNames);
  const names = value.filter(
    (name): name is string => typeof name === "string" && removed.has(name),
  );
  return names.length ? names : undefined;
}
