import type { DynamicWorkflowMode, RemoteTarget } from "@spark/shared";
import type { ISparkAgentService } from "@spark/services";

/**
 * Push the dynamic workflow user choice to remote Hosts (docs/dynamic-workflow/launch.md "The user's choice").
 *
 * Desktop-attached remote Hosts (SSH / WSL / Docker) cannot read the desktop's settings file, so the choice can only be pushed by the desktop:
 * pushed once when building remote workspace services, and pushed again to all online connections of this window when the local Host receives the change signal.
 * A standalone server has its own settings authority and is not pushed. A single connection failing (old versions do not know the method, connection dropped) is only reported,
 * without affecting other connections or blocking the remote connection establishment.
 */
export async function pushDynamicWorkflowUserModeToRemoteHosts(
  connections: ReadonlyArray<{
    target: RemoteTarget;
    sparkAgentService: Pick<ISparkAgentService, "syncDynamicWorkflowUserMode">;
  }>,
  mode: DynamicWorkflowMode | undefined,
  onError: (error: unknown) => void,
): Promise<void> {
  await Promise.all(
    connections
      .filter((connection) => connection.target.kind !== "server")
      .map(async (connection) => {
        try {
          await connection.sparkAgentService.syncDynamicWorkflowUserMode(mode ? { mode } : {});
        } catch (error) {
          onError(error);
        }
      }),
  );
}
