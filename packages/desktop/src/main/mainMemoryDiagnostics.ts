import { createMemoryDiagnosticsRegistry, type MemoryDiagnosticsRegistry } from "@spark/shared";

/**
 * Main-process memory diagnostic counter registry.
 * `index.ts` registers providers after instantiating TaskRealtimeBus / BroadcastHub / BrowserGuestManager;
 * `desktopResourceTelemetry.ts` collects once every 60 seconds into the main log.
 */
export const mainMemoryDiagnosticsRegistry: MemoryDiagnosticsRegistry =
  createMemoryDiagnosticsRegistry();
