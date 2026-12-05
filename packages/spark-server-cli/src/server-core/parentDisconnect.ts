export interface ParentDisconnectSource {
  once(event: "disconnect", listener: () => void): unknown;
  off(event: "disconnect", listener: () => void): unknown;
}

/**
 * registers Core's cleanup hook for Supervisor IPC disconnect.
 *
 * when Supervisor is force-killed it sends no shutdown command, and Core must still settle its own
 * HTTP/WebSocket and Agent resources, or it would bypass the data-root lock and become an orphan process.
 */
export function installParentDisconnectHandler(
  onDisconnect: () => void | Promise<void>,
  source: ParentDisconnectSource = process,
): () => void {
  const handler = (): void => {
    void onDisconnect();
  };
  source.once("disconnect", handler);
  return () => source.off("disconnect", handler);
}
