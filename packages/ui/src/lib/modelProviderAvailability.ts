import type { ModelSelectionView } from "@spark/services";

export interface ProviderAvailabilityState {
  readonly source: "registry";
  readonly hydrated: boolean;
  readonly providerCount: number;
  readonly hasUsableProvider: boolean;
}

export function resolveProviderAvailabilityState(params: {
  modelSelectionView: ModelSelectionView | null;
}): ProviderAvailabilityState {
  const providers = params.modelSelectionView?.providers ?? [];
  return {
    source: "registry",
    hydrated: params.modelSelectionView !== null,
    providerCount: providers.length,
    hasUsableProvider:
      params.modelSelectionView !== null &&
      providers.some((provider) => provider.models.length > 0),
  };
}

/**
 * Whether the first-run sign-in screen must open at startup.
 * A usable provider (API key, Ollama, any custom provider with models) is enough to enter the app.
 * Before, a missing providerFamilyDomain forced the screen open on every launch, even though
 * only Z.ai/BigModel sign-ins ever set that value, so Ollama/custom-key users saw it each time.
 */
export function shouldOpenStartupLoginEntry(params: {
  hasUser: boolean;
  hasUsableProvider: boolean;
  providerFamilyDomain: string | null | undefined;
}): boolean {
  if (params.hasUsableProvider) return false;
  return !params.providerFamilyDomain || !params.hasUser;
}

/** Sidebar account label from the user's configured providers, e.g. "Ollama" or "Ollama +1". */
export function resolveConfiguredAccountLabel(
  modelSelectionView: ModelSelectionView | null,
): string | null {
  const names = (modelSelectionView?.providers ?? [])
    .filter((provider) => provider.models.length > 0)
    .map((provider) => (provider.providerName?.trim() || String(provider.providerId)).trim())
    .filter((name) => name.length > 0);
  if (names.length === 0) return null;
  return names.length === 1 ? names[0]! : `${names[0]} +${names.length - 1}`;
}
