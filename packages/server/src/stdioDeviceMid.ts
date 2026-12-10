import { ensureTelemetryDeviceMid } from "@spark/services/node";

export interface EnsureRemoteServerDeviceMidOptions {
  /** Test-only injection; production always uses services' ensureTelemetryDeviceMid. */
  ensureDeviceMid?: () => Promise<string>;
  log: (...args: unknown[]) => void;
}

/**
 * On remote server startup, ensure the host has its own deviceMid.
 *
 * Remote workspaces (SSH/WSL/Docker) have no Desktop main process, and no process used to write
 * the device identity file on the remote host, while buildSparkSourceHeaders() only reads, never generates. Since 3.12.0 Start Plan entitlements are
 * queried by the remote itself, and billing/balance requests missing X-Device-Mid were rejected by the server as parameter error, so remote workspaces
 * could not see Start Plan models. Desktop main covers this duty locally via ensureDesktopDeviceMidSync; here the
 * remote stdio entry takes the same duty, reusing the same file, fields and lock, sharing one device identity with the co-located forge-cli.
 *
 * Failure does not block startup: a missing device identity only means one header fewer on Spark endpoint requests (same behavior as before the fix),
 * and no other remote server capability depends on it; log a warn with the reason here, never fabricate a device ID.
 */
export async function ensureRemoteServerDeviceMid(
  options: EnsureRemoteServerDeviceMidOptions,
): Promise<string | undefined> {
  const ensureDeviceMid = options.ensureDeviceMid ?? ensureTelemetryDeviceMid;
  try {
    return await ensureDeviceMid();
  } catch (error) {
    options.log(
      "telemetry deviceMid failed to initialize, Spark endpoint requests will go without X-Device-Mid:",
      error instanceof Error ? error.message : String(error),
    );
    return undefined;
  }
}
