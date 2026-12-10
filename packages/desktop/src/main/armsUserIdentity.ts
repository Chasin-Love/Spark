export interface ArmsUserIdentitySyncDeps {
  /** Device-dimension id, reported directly as the ARMS user.name. */
  deviceMid: string;
  /** Write into the ARMS user config (wraps armsRum.setConfig("user", ...) by default). */
  setUser: (user: { name: string }) => void;
}

export interface ArmsUserIdentitySync {
  /** Write deviceMid into ARMS user.name (with dedup). */
  refresh: () => void;
}

/**
 * Main-process ARMS RUM user identity sync: uniformly report device_mid as user.name.
 *
 * user.id is not written: the SDK skips config.user.id when events merge and forcibly rewrites it to an internal random value,
 * so it cannot be injected; user.name is not masked. And since setConfig("user", ...) replaces the whole user key
 * (not a field merge), only { name } is passed here, deliberately without id, matching the
 * user.name write in appARMSBootstrap.init and avoiding repeated overwrites.
 */
export function createArmsUserIdentitySync(
  deps: ArmsUserIdentitySyncDeps,
): ArmsUserIdentitySync {
  let lastWrittenName: string | null = null;

  function refresh(): void {
    if (deps.deviceMid === lastWrittenName) {
      return;
    }
    // The ARMS SDK throws synchronously when it was never initialized (telemetry off,
    // no endpoint, or init failure). Telemetry must never break the app: swallow the
    // failure and leave lastWrittenName unset so a later refresh retries after init.
    try {
      deps.setUser({ name: deps.deviceMid });
    } catch {
      return;
    }
    lastWrittenName = deps.deviceMid;
  }

  return { refresh };
}
