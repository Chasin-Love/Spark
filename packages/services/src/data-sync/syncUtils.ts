/** Small utilities shared by the data sync categories (used inside the Node-side implementation, not exported through the public entry). */

/** Turns an error into explanatory text that can be written into the import result. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** JSON serialization with sorted keys, used as the normalized input for the content hash of JSON-type entries (MCP, hooks). */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
