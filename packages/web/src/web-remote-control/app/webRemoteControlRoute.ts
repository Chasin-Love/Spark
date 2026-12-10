import { resolveWebRemoteControlRoutePathFromBaseUrl } from "@spark/shared";

interface WebRemoteControlRouteEnv {
  readonly VITE_WEB_REMOTE_CONTROL_ROUTE_PATH?: string;
  readonly BASE_URL: string;
}

/**
 * page routing is separated from the asset directory: multi-version OSS publishing uses `/remote/v4/<version>/` as the Vite base
 * so every sub-resource request carries its version, while the page entry stays `/remote/v4`. A build-time route variable overrides this;
 * when not injected (Docker, v3, dev `/remote`), keep deriving from BASE_URL, matching historical behavior.
 */
export function resolveWebRemoteControlRoutePath(env: WebRemoteControlRouteEnv): string {
  const explicitRoutePath = env.VITE_WEB_REMOTE_CONTROL_ROUTE_PATH?.trim();
  return resolveWebRemoteControlRoutePathFromBaseUrl(explicitRoutePath || env.BASE_URL);
}
