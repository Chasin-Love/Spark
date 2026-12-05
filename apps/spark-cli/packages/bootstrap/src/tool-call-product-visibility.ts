const EMPTY_TOOL_NAME_PLACEHOLDER = "empty_tool_name";

/**
 * Empty tool-name restore only serves model continuation and should not materialize as a user-visible tool row.
 * A fixed placeholder string may also be a legitimate tool name of registry / MCP / alias, and cannot alone be the hiding basis.
 * live only recognizes the raw empty name; cold/legacy also requires the placeholder name and the persisted original-name metadata to coexist.
 */
export function shouldHideInvalidToolCallFromProduct(
  toolName: unknown,
  metadata?: Record<string, unknown>,
): boolean {
  if (typeof toolName !== "string") return false;
  if (toolName.trim().length === 0) return true;

  const providerToolName = metadata?.providerToolName;
  return (
    toolName === EMPTY_TOOL_NAME_PLACEHOLDER &&
    providerToolName !== undefined &&
    typeof providerToolName === "string" &&
    providerToolName.trim().length === 0
  );
}
