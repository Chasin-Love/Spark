type OAuthCallback = (url: string) => void | Promise<void>;

export function createOAuthCallbackHandler(callback: OAuthCallback, notifyHandled: () => void) {
  return async (_event: unknown, url: string): Promise<void> => {
    try {
      await callback(url);
    } catch {
      // The preload only bridges the OAuth callback and the main-process handshake; it must not rethrow a renderer callback exception as an unhandled rejection.
      // Business errors are shown by the renderer itself; whether it succeeds or fails, the handled receipt must be sent back to main.
    } finally {
      notifyHandled();
    }
  };
}
