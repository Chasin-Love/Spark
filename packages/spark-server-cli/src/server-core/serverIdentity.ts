import { validateServerInstallOwnership } from "../runtime/installationOwnership.js";
import { resolveServerLayout } from "../runtime/paths.js";

/**
 * reads the install-level Server identity. A real Supervisor startup must provide the server root; when absent,
 * keep the HTTP factory's embedding/unit-test compatibility and let the caller decide whether to use the hostname fallback.
 */
export async function resolveCoreServerId(
  serverRoot = process.env.SPARK_SERVER_ROOT?.trim(),
): Promise<string | undefined> {
  if (!serverRoot) return undefined;
  const ownership = await validateServerInstallOwnership(resolveServerLayout(serverRoot));
  return ownership.installationId;
}
