/**
 * provider-provisioning-status standard call example: read the most recent result, and retry only when there is a lane and the most recent attempt failed.
 */
import type { ProviderProvisioningLaneStatus } from "@spark/shared";
import type { IProviderProvisioningStatusService } from "./contract.js";

export async function exampleRetryIfFailed(
  service: IProviderProvisioningStatusService,
  sourceServerId: string,
): Promise<ProviderProvisioningLaneStatus> {
  const status = await service.getStatus({ sourceServerId, waitForIdle: true });
  if (status.lane === "present" && status.lastResult?.outcome === "failed") {
    return service.retry({ sourceServerId });
  }
  return status;
}
