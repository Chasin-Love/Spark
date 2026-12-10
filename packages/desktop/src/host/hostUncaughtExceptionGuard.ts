export interface HostUncaughtExceptionGuardOptions {
  onRecovered: (error: Error, origin: NodeJS.UncaughtExceptionOrigin) => void;
  onFatal: (error: Error, origin: NodeJS.UncaughtExceptionOrigin) => void;
}

export function isRecoverableHostAllocationError(error: unknown): error is RangeError {
  return error instanceof RangeError && error.message === "Failed to allocate memory";
}

export function createHostUncaughtExceptionHandler({
  onRecovered,
  onFatal,
}: HostUncaughtExceptionGuardOptions): (
  error: Error,
  origin: NodeJS.UncaughtExceptionOrigin,
) => void {
  return (error, origin) => {
    if (!isRecoverableHostAllocationError(error)) {
      onFatal(error, origin);
      return;
    }

    try {
      // When Electron's built-in Node projects the peer certificate into a JS object during the TLS handshake,
      // a native Buffer allocation failure escapes the socket callback; a Utility Process aborts outright by default.
      // The same allocation error inside a normal Promise chain can be reclaimed by request timeout/retry, so only this specific error is isolated here,
      // and a log-report failure must not be escalated again into a process-level uncaught exception.
      onRecovered(error, origin);
    } catch {
      // Under memory pressure the diagnostic log itself may also fail to allocate, so the protection boundary must stay non-throwing.
    }
  };
}
