import type {
  createCodingPlanApiKeyResolver,
  createCliOAuthClient,
  BrowserOpenResult,
  CliOAuthInitData,
  CliOAuthPollData,
  CliOAuthUser,
  SharedSparkCredentialStore,
} from "@spark/adapters";
import type { EnvRecord } from "@spark/adapters/model";

export type CodingPlanProviderId = "bigmodel" | "zai";

export interface LoginSparkCliOptions {
  providerId?: CodingPlanProviderId;
  abortSignal?: AbortSignal;
  apiKeyResolver?: ReturnType<typeof createCodingPlanApiKeyResolver>;
  baseUrl?: string;
  credentialStore?: SharedSparkCredentialStore;
  env?: EnvRecord;
  httpClient?: Parameters<typeof createCliOAuthClient>[0]["httpClient"];
  noBrowser?: boolean;
  now?: () => number;
  onAuthorizeUrl?: (data: CliOAuthInitData) => void | Promise<void>;
  onBrowserOpen?: (result: BrowserOpenResult) => void | Promise<void>;
  onPollStatus?: (data: CliOAuthPollData) => void | Promise<void>;
  openBrowser?: (url: string) => Promise<BrowserOpenResult>;
  pollToken?: string;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  personalProviderConfigPath?: string;
}

export interface LoginSparkCliResult {
  browser?: BrowserOpenResult;
  configPath: string;
  credentialsPath: string;
  model: string;
  providerId: CodingPlanProviderId;
  user: CliOAuthUser;
}

// BigModel and Z.ai share server-side polling login, only with providerId fixed to bigmodel.
export type LoginBigmodelCodingPlanOptions = Omit<LoginSparkCliOptions, "providerId">;
export type LoginBigmodelCodingPlanResult = LoginSparkCliResult & { providerId: "bigmodel" };

export interface ConfigureCodingPlanApiKeyOptions {
  apiKey: string;
  credentialStore?: SharedSparkCredentialStore;
  env?: EnvRecord;
  personalProviderConfigPath?: string;
  providerId: CodingPlanProviderId;
}

export interface ConfigureCodingPlanApiKeyResult {
  configPath: string;
  model: string;
  providerId: CodingPlanProviderId;
}

export interface LogoutSparkCliOptions {
  credentialStore?: SharedSparkCredentialStore;
  env?: EnvRecord;
  /** Spark: the caller's --yes. Skips the manual-API-key removal question. */
  assumeYes?: boolean;
  /**
   * Spark: asked before logout removes API keys the user typed in himself.
   * Return false to abort the whole logout (nothing is removed). Callers
   * without a prompt keep the old behavior (keys removed without asking).
   */
  confirmManualKeyRemoval?: (count: number) => Promise<boolean>;
}

export interface LogoutSparkCliResult {
  credentialsPath: string;
  /** Spark: true when the user declined at the confirm wall; nothing was removed. */
  cancelled?: boolean;
  /** Spark: how many manually entered API keys logout removed or would remove. */
  manualApiKeyCount?: number;
}

export class SparkCliLoginError extends Error {
  readonly code:
    | "auth_failed"
    | "auth_timeout"
    | "config_update_failed"
    | "credential_write_failed";

  constructor(
    code: SparkCliLoginError["code"],
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options);
    this.name = "SparkCliLoginError";
    this.code = code;
  }
}
