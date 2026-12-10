import type { ResourceUsageSnapshot } from "@spark/shared";
import type { ResourceManagerAppProps } from "@/resource-manager/contract.js";

/** Desktop preload injects the existing snapshot query and sampling start/stop, and the UI does not re-attribute processes. */
export function resourceManagerExample(
  getSnapshot: () => Promise<ResourceUsageSnapshot>,
  setSamplingActive: (active: boolean) => void,
): ResourceManagerAppProps {
  return { getSnapshot, setSamplingActive, initialTab: "cpu" };
}
