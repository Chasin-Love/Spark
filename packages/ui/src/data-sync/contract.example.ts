/**
 * Standard data-sync call example: the settings page uses this machine's base services as source, and the device's source-settings attachment as target.
 */
import type { DataSyncDialogProps, IServiceAccessor } from "./contract.js";

export function exampleDataSyncDialogProps(params: {
  sourceServices: IServiceAccessor;
  targetServices: IServiceAccessor | undefined;
  online: boolean;
  recordResult: DataSyncDialogProps["onPushFinished"];
  close(): void;
}): DataSyncDialogProps {
  return {
    open: true,
    device: {
      sourceServerId: "00000000-0000-4000-8000-000000000001",
      name: "dev-box",
      description: "SSH · dev@example.com:22",
    },
    online: params.online,
    sourceServices: params.sourceServices,
    targetServices: params.targetServices,
    onOpenChange: (open) => {
      if (!open) params.close();
    },
    onPushFinished: params.recordResult,
  };
}
