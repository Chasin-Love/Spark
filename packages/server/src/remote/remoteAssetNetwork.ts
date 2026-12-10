export interface RemoteAssetNetworkPort {
  fetch: typeof globalThis.fetch;
}

export function resolveRemoteAssetFetch(
  network: RemoteAssetNetworkPort | undefined,
): typeof globalThis.fetch {
  // Desktop Host's remote asset downloads used to call global fetch directly, bypassing the settings-page proxy.
  // a standalone server has no Desktop settings authority; keep the existing direct-connection contract when nothing is injected.
  return network?.fetch ?? globalThis.fetch.bind(globalThis);
}
