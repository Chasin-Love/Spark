// Bootstrap public API surface.

export * from "./app/create-app.js";
export type {
  ListSparkSessionsOptions,
  PromptInput,
  ResolveLatestSessionOptions,
  ResumeOptions,
  RunZCodeProtocolAgentOptions,
  SendInputOptions,
  SendInputResult,
  SetLocaleResult,
  SteerTurnOptions,
  SubmitPromptOptions,
  UserPromptInput,
  SparkApp,
  SparkAppOptions,
  SparkModelOption,
} from "./app/types.js";
export * from "./auth-login.js";
export {
  inspectSparkCustomCommand,
  listSparkCustomCommands,
  loadSparkCustomCommand,
} from "./custom-commands.js";
export type {
  InspectSparkCustomCommandOptions,
  ListSparkCustomCommandsOptions,
  SparkCustomCommandInspection,
} from "./custom-commands.js";
export { createModelAdapter } from "./model-factory.js";
export type { CreateModelAdapterOptions } from "./model-factory.js";
export {
  createDefaultProviderEndpointRoutingPort,
  resolveProcessProviderEndpointRoutingPort,
} from "./provider-endpoint-routing.js";
export type {
  CreateDefaultProviderEndpointRoutingPortOptions,
  ResolveProcessProviderEndpointRoutingPortOptions,
} from "./provider-endpoint-routing.js";
export { startProcessProviderRegistryRuntime } from "./app/process-provider-registry-runtime.js";
export type { ProcessProviderRegistryRuntimeOptions } from "./app/process-provider-registry-runtime.js";
export {
  addSparkPluginMarketplace,
  getSparkPluginsOverview,
  installSparkMarketplacePlugin,
  listSparkPlugins,
  removeSparkPluginMarketplace,
  resolveSparkPlugins,
  setSparkPluginEnabled,
  uninstallSparkMarketplacePlugin,
  updateSparkMarketplacePlugin,
  updateSparkPluginMarketplace,
  validateSparkPluginPath,
} from "./plugins.js";
export type {
  AddSparkMarketplaceOptions,
  InstallSparkMarketplacePluginOptions,
  ListSparkPluginsOptions,
  RemoveSparkMarketplaceOptions,
  ResolveSparkPluginsOptions,
  SetSparkPluginEnabledOptions,
  SetSparkPluginEnabledResult,
  UninstallSparkMarketplacePluginOptions,
  UpdateSparkMarketplaceOptions,
  UpdateSparkMarketplacePluginOptions,
  ValidateSparkPluginPathOptions,
  SparkAvailablePluginData,
  SparkInstalledPluginData,
  SparkMarketplaceSummaryData,
  SparkMarketplaceUpdateData,
  SparkPluginInstallData,
  SparkPluginUpdateData,
  SparkPluginsOverviewData,
} from "./plugins.js";
export { runZCodeProtocolAgent } from "./zcode-protocol-entrypoint.js";
// Exposed for the CLI's --output-format stream-json: it needs the same event
// shape the protocol server emits, rather than inventing a second one.
export { mapSessionEvent } from "./zcode-protocol/session-mapper.js";
export { prepareSparkTelemetryEnv, shutdownSparkTelemetry } from "./telemetry-bootstrap.js";
export type { SessionTranscriptMessage, SessionTranscriptPart } from "./session-transcript.js";
export { listSparkSessions, resolveLatestSession } from "./sessions.js";
export { inspectSparkSkill, listSparkSkills } from "./skills.js";
export type {
  InspectSparkSkillOptions,
  ListSparkSkillsOptions,
  SparkSkillInspection,
} from "./skills.js";
// Exposed for the CLI's headless slash routing: it must decide "is this a real
// custom command?" with the *same* reserved-name gate the app facade's
// customCommandPromptResolver applies, or the two disagree and a reserved name
// reaches the model as literal prompt text. See prompt-command.ts.
export { isReservedSparkSlashCommandName } from "./slash-command-surface.js";
export {
  grantWorkspaceHookTrust,
  inspectWorkspaceHookTrust,
  revokeWorkspaceHookTrustCli,
} from "./workspace-hook-trust-cli.js";
export type {
  WorkspaceHookTrustCliItem,
  WorkspaceHookTrustCliStatus,
  WorkspaceHookTrustCliTarget,
} from "./workspace-hook-trust-cli.js";

export {
  createOfficialPluginPreparation,
  type OfficialPluginPreparation,
} from "./app/bundled-plugins.js";
// Embedded calls reuse the product request assembly, avoiding source-header and network config drift.
export { createRuntimeAiSdkModelExecutionConfig } from "./model-config.js";
export { createGenericProviderWriter, resolveGenericProviderConfigPath } from "./generic-provider-writer.js";
