import { DEFERRED_TOOL_CALL_NAME, type ModelToolContract } from "@spark/contracts";
import { wrapSystemReminderForSource } from "../../system-reminder/source.js";

// Encodings are reused within this request only; the next request must read the current definitions, leaving no stale schema across requests.
export function createLocalToolDefinitionRenderer(): (tool: ModelToolContract) => string {
  const definitions = new Map<ModelToolContract, string>();
  return (tool) => {
    let definition = definitions.get(tool);
    if (definition === undefined) {
      definition = `<function>${JSON.stringify({ description: tool.description ?? "", name: tool.name, parameters: tool.inputSchema })}</function>`;
      definitions.set(tool, definition);
    }
    return definition;
  };
}

export function localToolsAlreadyLoadedReminder(names: readonly string[]): string {
  // The guidance belongs to the current tool result, wrapped inline; it does not join MCS reordering as an attachment.
  return wrapSystemReminderForSource(
    "tool_result_warning",
    `Tool definitions already available in this conversation: ${names.join(", ")}. Use ${DEFERRED_TOOL_CALL_NAME} with {name, input} to execute these tools. Searching again does not execute them.`,
  );
}

export function localToolsLoadedReminder(names: readonly string[]): string {
  const action = names.length === 1 ? "Call it now" : "Call them now";
  return wrapSystemReminderForSource(
    "tool_result_warning",
    `Loaded: ${names.join(", ")}. ${action} with ${DEFERRED_TOOL_CALL_NAME} {"name":"<tool name>","input":{...}}, using the exact tool name and filling input according to its schema above. No additional LocalToolSearch is needed before calling these tools.`,
  );
}
