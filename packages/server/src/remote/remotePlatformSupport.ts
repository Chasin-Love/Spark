import type { PublicSparkErrorCode } from "@spark/shared";
import type { RemoteEnvironment } from "@spark/server/remote/backend.js";

export const WINDOWS_NATIVE_REMOTE_UNSUPPORTED_MESSAGE =
  "Remote mode currently only supports POSIX shell environments. Native Windows remote hosts are not supported yet";

/**
 * error for an unsupported remote platform; carries a public code so the UI can show a dedicated reason
 * instead of a generic "remote environment check failed" or "download failed".
 */
export function createUnsupportedRemotePlatformError(message: string): Error {
  return Object.assign(new Error(message), {
    code: "remote-platform-unsupported" satisfies PublicSparkErrorCode,
  });
}

export function assertSupportedRemoteEnvironment(env: RemoteEnvironment): void {
  if (env.platform !== "win32") {
    return;
  }

  // deploy/connect each used to hardcode their own Windows rejection, inviting skipDeploy bypasses and inconsistent messages later.
  // the current remote backend and start commands still depend on a POSIX shell; centralize the capability boundary first and open up uniformly once the Windows shell strategy lands.
  throw createUnsupportedRemotePlatformError(WINDOWS_NATIVE_REMOTE_UNSUPPORTED_MESSAGE);
}
