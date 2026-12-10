import { isApiKeyAccess } from "@spark/provider";
import type {
  ConfigValidationIssue,
  AccountProviderState,
  ModelConfigObject,
  ProviderConfigObject,
  ProviderSettingsProviderView,
} from "@spark/provider";

/** The Provider state used by the settings page during one editing session. */
export interface ProviderSettingsFormProvider extends Pick<
  ProviderSettingsProviderView,
  "providerName" | "templateId"
> {
  providerId: string;
  /** A patch only for this one explicit rename; other edits must not materialize the inherited name into personal config. */
  providerNameUpdate?: string | null;
  /** The outer patch only for this one explicit toggle; ordinary field edits do not copy the inherited enabled value. */
  enabledUpdate?: boolean;
  enabled: boolean;
  /** The state the Registry derives from the current Official, Personal and Account Facts. */
  executable: boolean;
  accountState?: AccountProviderState;
  issues?: readonly ConfigValidationIssue[];
  hasPersonalConfig: boolean;
  /** The Renderer modifies and submits only this one sparse Personal Overlay. */
  personalConfig: ProviderConfigObject;
  /** Read-only inherited baseline and immediate form display values; not persisted directly. */
  config: ProviderConfigObject;
  models: ProviderSettingsFormModel[];
}

/** The Model state used by the settings page during one editing session. */
export interface ProviderSettingsFormModel {
  kind: "candidate";
  modelId: string;
  builtin: boolean;
  /** The Built-in Rule resolution before the Personal Rule overlays, used by the editor to express inheritance and sparse overrides. */
  inheritedConfig?: ModelConfigObject;
  personalConfig: ModelConfigObject;
  /** Absent or true means follow the Built-in recommended config; false means a fixed personal config. */
  useRecommendedConfig?: boolean;
  config: ModelConfigObject;
  hasPersonalConfig: boolean;
  executable: boolean;
  selectable: boolean;
  issues?: readonly ConfigValidationIssue[];
}

export function getProviderFormLabel(
  provider: Pick<ProviderSettingsFormProvider, "providerId" | "providerName">,
): string {
  return provider.providerName?.trim() || provider.providerId;
}

export function getProviderFormApiKey(
  provider: Pick<ProviderSettingsFormProvider, "config">,
): string {
  return isApiKeyAccess(provider.config.access) ? (provider.config.access.apiKey ?? "") : "";
}

export function getProviderFormApiKeyManagementUrl(
  provider: Pick<ProviderSettingsFormProvider, "config">,
): string | undefined {
  return isApiKeyAccess(provider.config.access)
    ? (provider.config.access.apiKeyManagementUrl ?? undefined)
    : undefined;
}
