import type { OAuthProviderId } from "@spark/shared";
import { createBigModelProviderRuntimeConfig } from "./providers/bigmodelProviderConfig.js";
import {
  createZaiProviderRuntimeConfig,
  createZaiCnProviderRuntimeConfig,
} from "./providers/zaiProviderConfig.js";

/** Provider runtime config (visible only to the host process) */
export interface OAuthProviderRuntimeConfig {
  id: OAuthProviderId;
  displayName: string;
  enabled: boolean;
  order: number;
  authorizeUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  appId: string;
  redirectUri: string;
  businessLoginUrl?: string;
  appSecret?: string;
}

/** OAuth global runtime config */
export interface OAuthRuntimeConfig {
  providers: OAuthProviderRuntimeConfig[];
}

/**
 * Generates the OAuth config from runtime environment variables.
 *
 * Note: this may be used only in the host process, to avoid exposing sensitive config to the renderer.
 */
export function createOAuthRuntimeConfig(env: NodeJS.ProcessEnv = process.env): OAuthRuntimeConfig {
  return {
    providers: [
      createBigModelProviderRuntimeConfig(env),
      createZaiProviderRuntimeConfig(env),
      createZaiCnProviderRuntimeConfig(env),
    ],
  };
}
