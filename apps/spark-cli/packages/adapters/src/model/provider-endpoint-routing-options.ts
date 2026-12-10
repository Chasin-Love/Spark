import type { HttpClientPort, Logger } from "@spark/contracts";

/** The runtime environment injected by bootstrap; implementations must not modify a Provider's persisted config.*/
export interface ProviderEndpointRoutingFactoryOptions {
  endpointOrigin: string;
  appVersion?: string;
  httpClient: HttpClientPort;
  logger?: Logger;
  readSparkJwt?: () => Promise<string | null>;
  sourceHeaders?: () =>
    | Promise<Readonly<Record<string, string>>>
    | Readonly<Record<string, string>>;
}
