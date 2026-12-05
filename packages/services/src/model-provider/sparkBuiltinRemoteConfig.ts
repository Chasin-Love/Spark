import { downloadSparkBuiltinRelease, type SparkBuiltinDownloadResult } from "@spark/provider-node";
import type { ApiClient, SparkJwtTokenResolver } from "@spark/shared";

export interface FetchSparkBuiltinRemoteReleaseOptions {
  readonly apiClient: ApiClient;
  readonly endpointOrigin: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly signal?: AbortSignal;
  readonly resolveZcodeJwtToken?: SparkJwtTokenResolver;
  readonly reuseUrl?: string;
}

/** Services inject only the existing network assembly; URL, budget and Release checks are implemented solely by provider-node. */
export async function fetchSparkBuiltinRemoteRelease(
  options: FetchSparkBuiltinRemoteReleaseOptions,
): Promise<SparkBuiltinDownloadResult> {
  return downloadSparkBuiltinRelease({
    endpointOrigin: options.endpointOrigin,
    appVersion: options.appVersion,
    platform: options.platform,
    signal: options.signal,
    resolveZcodeJwtToken: options.resolveZcodeJwtToken,
    request: (url, init) => options.apiClient.request(url, init),
    ...(options.reuseUrl ? { reuseUrl: options.reuseUrl } : {}),
  });
}
