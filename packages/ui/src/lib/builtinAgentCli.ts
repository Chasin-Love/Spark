import {
  normalizeAgentProviderToSparkAgent,
  normalizeAgentProvidersToSparkAgent,
  type SparkProvider,
  type AppSettings,
} from "@spark/shared";
const INSTALLABLE_AGENT_CLI_PROVIDERS: SparkProvider[] = [];

export type BuiltinAgentCliStatus =
  | "enabled"
  | "enabling"
  | "disabling"
  | "disabled";

function normalizeEnabledBuiltinAgentCliProviders(
  providers?: ReadonlyArray<SparkProvider>,
): SparkProvider[] {
  return normalizeAgentProvidersToSparkAgent(providers);
}

export function getEnabledBuiltinAgentCliProviders(
  settings: Pick<AppSettings, "enabledBuiltinAgentCliProviders"> | null | undefined,
): SparkProvider[] {
  return normalizeEnabledBuiltinAgentCliProviders(
    settings?.enabledBuiltinAgentCliProviders,
  );
}

export function requiresBuiltinAgentCliInstall(provider: SparkProvider): boolean {
  return INSTALLABLE_AGENT_CLI_PROVIDERS.includes(provider);
}

export function resolveBuiltinAgentCliStatus(params: {
  provider: SparkProvider;
  enabledProviders: readonly SparkProvider[];
  enablingProvider: SparkProvider | null;
  disablingProvider: SparkProvider | null;
}): BuiltinAgentCliStatus {
  // Bugfix: a non-installed builtin agent provider is already provided by the current runtime and does not depend on settings.enabledBuiltinAgentCliProviders.
  // Here enabled is returned uniformly, so a settings default, hot update or stale config never misjudges glm as disabled and locks the send entry.
  if (!requiresBuiltinAgentCliInstall(params.provider)) {
    return "enabled";
  }

  if (params.enablingProvider === params.provider) {
    return "enabling";
  }

  if (params.disablingProvider === params.provider) {
    return "disabling";
  }

  return params.enabledProviders.includes(params.provider) ? "enabled" : "disabled";
}

export function getEffectiveBuiltinAgentCliProvider(
  _settings: Pick<AppSettings, "enabledBuiltinAgentCliProviders"> | null | undefined,
  provider: SparkProvider,
): SparkProvider {
  // Bugfix: the selectedProvider in workspace/store may retain a stale third-party provider.
  // If the UI kept consuming this value directly, menus and task creation would treat the old agent as available.
  // Here it uniformly falls back to the always-available glm, so the UI state never forks from the agent server's single source of truth.
  return normalizeAgentProviderToSparkAgent(provider);
}
