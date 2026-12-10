const SPARK_JWT_INVALID_RESTART_MARKER_KEY = "spark:auth:jwt-invalid-restart";

interface RestartMarkerStorage {
  getItem(key: string): string | null;
  removeItem(key: string): void;
  setItem(key: string, value: string): void;
}

function resolveStorage(storage?: RestartMarkerStorage): RestartMarkerStorage | null {
  if (storage) {
    return storage;
  }
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

export function markZcodeJwtInvalidRestart(storage?: RestartMarkerStorage): void {
  resolveStorage(storage)?.setItem(SPARK_JWT_INVALID_RESTART_MARKER_KEY, "1");
}

export function consumeZcodeJwtInvalidRestartMarker(storage?: RestartMarkerStorage): boolean {
  const resolved = resolveStorage(storage);
  if (!resolved || resolved.getItem(SPARK_JWT_INVALID_RESTART_MARKER_KEY) !== "1") {
    return false;
  }
  // This flag serves only this restart; if it is not deleted at read time, later normal startups would still be forced back to the login page.
  resolved.removeItem(SPARK_JWT_INVALID_RESTART_MARKER_KEY);
  return true;
}
