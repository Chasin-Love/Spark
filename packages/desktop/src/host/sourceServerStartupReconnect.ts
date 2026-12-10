import type { AppSettings } from "@spark/shared";

/**
 * The only gate orchestration for Host startup silent-reconnect batches (contract section 8.2):
 * - `remoteStartupAutoReconnectEnabled === false` skips the whole startup batch (not even candidate enumeration runs);
 * - `true` or a missing field (old settings) both count as enabled, keeping current behavior and triggering no migration;
 * - the switch only acts on this entry; manual connections and disconnect retrying/offline recovery do not read this setting.
 * Extracted from host/index.ts into a pure orchestration function so the gate behavior can be unit-tested; runtime behavior is identical to before the extraction.
 */
export async function runStartupReconnectBatch<TCandidate, TResult>(deps: {
  getSettings: () => Promise<Pick<AppSettings, "remoteStartupAutoReconnectEnabled">>;
  listCandidates: () => Promise<TCandidate[]>;
  reconnect: (candidates: TCandidate[]) => Promise<TResult[]>;
}): Promise<TResult[]> {
  const settings = await deps.getSettings();
  if (settings.remoteStartupAutoReconnectEnabled === false) return [];
  return await deps.reconnect(await deps.listCandidates());
}
