import type { TraceContext } from "../tracing/tracer.js";

export interface ProviderEndpointRoutingDecision {
  headers?: Readonly<Record<string, string>>;
  routed: boolean;
  url: string;
}

export interface ProviderEndpointRoutingResolveOptions {
  apiKeyId?: string;
  signal?: AbortSignal;
  trace?: TraceContext;
}

/**
 * The dynamic endpoint decision boundary of model provider transports.
 *
 * An implementation may refresh remote config on demand, but must not modify or persist the provider baseURL.
 */
export interface ProviderEndpointRoutingPort {
  resolve(
    requestUrl: string,
    options?: ProviderEndpointRoutingResolveOptions,
  ): Promise<ProviderEndpointRoutingDecision>;
}
