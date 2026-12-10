import type { Logger, ModelRequestObservation } from "@spark/contracts";
import type { RegistryProviderConfig } from "@spark/provider";

export interface ModelRequestObservationSource {
  take(requestId: string): ModelRequestObservation[];
}

export interface ModelRequestSecurityPort extends ModelRequestObservationSource {
  protectTransport(input: {
    providerId: string;
    providerConfig: {
      access: RegistryProviderConfig["access"];
      baseURL: string;
      apiKey?: string;
      headers?: Record<string, string>;
    };
    transport: typeof globalThis.fetch;
  }): typeof globalThis.fetch;
}

/** The process shares only reusable resources; each model executor still holds independent request state.*/
export interface ModelRequestSecurityState {
  createExecution(options: { logger?: Logger }): ModelRequestSecurityPort;
}
