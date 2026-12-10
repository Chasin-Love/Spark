import type { SparkEnv } from "@spark/shared";

export function shouldShowRemoteConnectionEntry(params: {
  env: SparkEnv;
  isIntranet: boolean;
}): boolean {
  void params;
  return true;
}

export function useRemoteConnectionEntryVisibility(): boolean {
  // The SSH entry used to reuse the internal-only gate, so in production the external network environment would be hidden along with it.
  // But whether SSH is usable depends on the target machine, the network link and credentials, and should not depend on "whether the current client is on the intranet".
  // Remote connection is a general SSH capability and should not be gated by the intranet policy of a retired product.
  return true;
}
