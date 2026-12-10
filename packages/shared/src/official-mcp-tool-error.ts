/* The structured identifier the official Server MCP sends down when a tool call is intercepted / fails.
 *
 * The server renders it as the **JSON text of the tool error content** (not `_meta`):
 * `{"error_code":"quota_exceeded","message":"...","request_id":"..."}`
 * see `ToolError.Error()` in forge-server `internal/domain/servermcp/toolerror.go`.
 *
 * It is placed in shared because there are three consumers in different packages:
 * - `apps/spark-cli/packages/core`: parses the MCP result and carries the code into the tool result display;
 * - `packages/shared/src/forge-protocol-v4/rows.ts`: the row schema validates the code;
 * - `packages/ui`: decides the copy and action of the prompt above the input box by code.
 * The three must share one source, otherwise when a new code is added one side would recognize it and another would drop it.
 */

/**
 * The codes on which the client changes interface behavior.
 *
 * The server also has `internal_error`, which is **deliberately not here**: it is the catch-all mask for 'every other failure'
 * (details stay only in server logs), the user cannot resolve it on their own, and no prompt should pop up.
 */
export const OFFICIAL_MCP_TOOL_ERROR_CODES = ["quota_exceeded", "coding_plan_required"] as const;

export type OfficialMcpToolErrorCode = (typeof OFFICIAL_MCP_TOOL_ERROR_CODES)[number];

const OFFICIAL_MCP_TOOL_ERROR_CODE_SET = new Set<string>(OFFICIAL_MCP_TOOL_ERROR_CODES);

export interface OfficialMcpToolError {
  code: OfficialMcpToolErrorCode;
  /** The human-readable English text given by the server; used only for logs and troubleshooting, and interface copy goes through i18n. */
  message?: string;
  /** The server request id, for reconciling with backend logs. */
  requestId?: string;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Parse the structured identifier from the tool error text.
 *
 * Strict parsing: it must be a JSON object and `error_code` must hit a known code, otherwise undefined is returned.
 * No text-matching fallback is done, because that would make it silently fail whenever the server changes one sentence.
 */
export function parseOfficialMcpToolError(text: string): OfficialMcpToolError | undefined {
  const trimmed = text.trim();
  // First rule out the vast majority of ordinary error texts by their first character, to avoid going into JSON.parse on every failure.
  if (!trimmed.startsWith("{")) return undefined;

  let payload: unknown;
  try {
    payload = JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
  if (typeof payload !== "object" || payload === null) return undefined;

  const record = payload as Record<string, unknown>;
  const code = readString(record.error_code);
  if (!code || !OFFICIAL_MCP_TOOL_ERROR_CODE_SET.has(code)) return undefined;

  const message = readString(record.message);
  const requestId = readString(record.request_id);
  return {
    code: code as OfficialMcpToolErrorCode,
    ...(message ? { message } : {}),
    ...(requestId ? { requestId } : {}),
  };
}
