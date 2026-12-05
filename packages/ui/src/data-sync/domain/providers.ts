import type { ProviderProvisioningLaneStatus, ProviderSettingsView } from "@/data-sync/contract.js";

/** One row of the model provider category (read-only). The API Key is masked at projection time, and plaintext never enters the dialog state. */
export interface DataSyncProviderRow {
  providerId: string;
  name: string;
  endpoint?: string;
  /** The enabled model IDs. */
  models: string[];
  maskedApiKey?: string;
}

const MASK = "••••";

/** Keep only the last 4 characters; shorter Keys are masked entirely, to avoid leaking most of the content. */
export function maskDataSyncApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  return trimmed.length >= 12 ? `${MASK}${trimmed.slice(-4)}` : `${MASK}${MASK}`;
}

/** Providers in this machine's Personal Layer: only those with personalConfig are listed, in the Settings View order. */
export function toDataSyncProviderRows(view: ProviderSettingsView): DataSyncProviderRow[] {
  return view.providers
    .filter((provider) => provider.personalConfig !== undefined)
    .map((provider) => {
      const endpoint = provider.effectiveConfig.api?.baseUrl?.trim();
      const access = provider.effectiveConfig.access;
      // Account-type providers (sign-in state) have no apiKey field; only Key-type providers show a mask.
      const apiKey = access && "apiKey" in access ? access.apiKey?.trim() : undefined;
      return {
        providerId: provider.providerId,
        name: provider.providerName ?? provider.providerId,
        ...(endpoint ? { endpoint } : {}),
        models: provider.models.filter((model) => model.enabled).map((model) => model.modelId),
        ...(apiKey ? { maskedApiKey: maskDataSyncApiKey(apiKey) } : {}),
      };
    });
}

/** The display state of the category's top status row; during `retrying` it is shown as running. */
export type DataSyncProvisioningDisplay =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "none" }
  | { kind: "running" }
  | { kind: "never" }
  | { kind: "success"; at: number }
  | { kind: "failed"; at: number; errorCode?: string };

export function resolveDataSyncProvisioningDisplay(
  view:
    | { phase: "loading" }
    | { phase: "error" }
    | { phase: "ready"; status: ProviderProvisioningLaneStatus },
  retrying: boolean,
): DataSyncProvisioningDisplay {
  if (view.phase !== "ready") return { kind: view.phase };
  const { status } = view;
  if (status.lane === "none") return { kind: "none" };
  if (retrying || status.running) return { kind: "running" };
  if (!status.lastResult) return { kind: "never" };
  return status.lastResult.outcome === "success"
    ? { kind: "success", at: status.lastResult.at }
    : {
        kind: "failed",
        at: status.lastResult.at,
        ...(status.lastResult.errorCode ? { errorCode: status.lastResult.errorCode } : {}),
      };
}
