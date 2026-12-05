import type { IDisposable } from "@spark/rpc";
import {
  createMemoryDiagnosticsRegistry,
  type MemoryDiagnosticsProvider,
  type MemoryDiagnosticsRegistry,
} from "@spark/shared";

/**
 * Process-level memory diagnostics counter registry for services.
 *
 * Each service factory registers a read-only provider at creation and unregisters at disposeAll; the Host collects every 60 seconds
 * and writes the local log. This is not on the service interface so diagnostic methods are not exposed to the RPC channel.
 */
export const memoryDiagnosticsRegistry: MemoryDiagnosticsRegistry =
  createMemoryDiagnosticsRegistry();

export function registerMemoryDiagnosticsProvider(
  name: string,
  provider: MemoryDiagnosticsProvider,
): IDisposable {
  return memoryDiagnosticsRegistry.register(name, provider);
}

export function collectServiceMemoryDiagnostics(): Record<string, number> {
  return memoryDiagnosticsRegistry.collect();
}
