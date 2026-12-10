import type {
  NetworkCaptureBridge,
  ResourceUsageSnapshot,
  StorageManagementBridge,
} from "@spark/shared";

export type ResourceManagerTab = "cpu" | "memory" | "storage" | "network";

/** Metrics are provided by Host/Main; the UI holds only the display snapshot and expand state. */
export interface ResourceManagerAppProps {
  /** Absent means the bridge is unavailable; the query does not start an Agent and does not change business state. */
  getSnapshot?: () => Promise<ResourceUsageSnapshot>;
  /** Enabled on the CPU/memory page, and disabled on leaving or unmounting, canceling in-flight sampling. */
  setSamplingActive?: (active: boolean) => void;
  storage?: StorageManagementBridge;
  network?: NetworkCaptureBridge;
  refreshIntervalMs?: number;
  initialTab?: ResourceManagerTab;
}
