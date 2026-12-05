import type { ProviderProvisioningLaneStatus } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * The data sync page's "Model providers" category reads / retries this device's Provisioning lane (docs/remote/data-sync.md).
 * The only data source is the Main coordinator's lane (in memory, not persisted); registered only on the desktop local Host,
 * and does not enter the remote workspace RPC contract, the source-settings service set or the phone allowlist.
 */
export interface IProviderProvisioningStatusService {
  /** The most recent result; with `waitForIdle`, returns after the current execution (including trailing sync) finishes. */
  getStatus(params: {
    sourceServerId: string;
    waitForIdle?: boolean;
  }): Promise<ProviderProvisioningLaneStatus>;
  /** User retry after the most recent failure: reuses the same lane; when there is no lane it does not execute and returns "no lane". */
  retry(params: { sourceServerId: string }): Promise<ProviderProvisioningLaneStatus>;
}

export const IProviderProvisioningStatusService =
  createServiceDescriptor<IProviderProvisioningStatusService>(
    ServiceChannels.ProviderProvisioningStatus,
  );
