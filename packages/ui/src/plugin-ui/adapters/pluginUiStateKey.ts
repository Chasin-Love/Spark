/** The page needs only a stable identifier, and the internal key containing the workspace path and session identity must not be passed down directly. */
export async function pluginUiStateKey(surfaceKey: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(surfaceKey));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
