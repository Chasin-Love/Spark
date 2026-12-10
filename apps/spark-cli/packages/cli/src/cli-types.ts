import type { TuiReadClipboardImage, TuiWriteClipboardText } from "@spark/tui";
import type { UiLocale } from "@spark/i18n";
import type { Logger } from "@spark/contracts";
import type {
  createManagedCdpBrowserRuntime,
  ManagedCdpBrowserRuntimeOptions,
} from "@spark/adapters/browser";
import type {
  createDefaultProviderEndpointRoutingPort,
  createModelAdapter,
  createSparkApp,
  CreateDefaultProviderEndpointRoutingPortOptions,
  CreateModelAdapterOptions,
  configureCodingPlanApiKey,
  ConfigureCodingPlanApiKeyOptions,
  inspectSparkSkill,
  inspectWorkspaceHookTrust,
  grantWorkspaceHookTrust,
  revokeWorkspaceHookTrustCli,
  inspectSparkCustomCommand,
  InspectSparkCustomCommandOptions,
  InspectSparkSkillOptions,
  loginSparkCli,
  loginBigmodelCodingPlan,
  LoginBigmodelCodingPlanOptions,
  LoginSparkCliOptions,
  listSparkCustomCommands,
  ListSparkCustomCommandsOptions,
  loadSparkCustomCommand,
  listSparkSessions,
  listSparkSkills,
  ListSparkSessionsOptions,
  ListSparkSkillsOptions,
  logoutSparkCli,
  LogoutSparkCliOptions,
  resolveLatestSession,
  ResolveLatestSessionOptions,
  RunForgeProtocolAgentOptions,
  prepareSparkTelemetryEnv,
  startProcessProviderRegistryRuntime,
  shutdownSparkTelemetry,
  SparkAppOptions,
} from "@spark/bootstrap";
import type { CliEnv, DotenvLoadResult, LoadCliDotenvOptions } from "./env.js";
import type { PluginsCommandOverrides } from "./plugins-command.js";
import type { CliShutdownProcess } from "./shutdown.js";
import type { resolveWorkspaceGitBranch } from "./tui-workspace-git.js";

export type BootstrapModule = typeof import("@spark/bootstrap");

export interface RunDependencies extends PluginsCommandOverrides {
  migrateStorage?: () => Promise<import("@spark/shared/sqlite-migrations").MigrationResult>;
  protocolLifecycle?: RunForgeProtocolAgentOptions["lifecycle"];
  protocolInput?: NodeJS.ReadableStream;
  createManagedCdpBrowserRuntime?: (
    options?: ManagedCdpBrowserRuntimeOptions,
  ) => ReturnType<typeof createManagedCdpBrowserRuntime>;
  createModelAdapter?: (
    options?: CreateModelAdapterOptions,
  ) => ReturnType<typeof createModelAdapter>;
  createProviderEndpointRoutingPort?: (
    options: CreateDefaultProviderEndpointRoutingPortOptions,
  ) => ReturnType<typeof createDefaultProviderEndpointRoutingPort>;
  createSparkApp?: (
    options?: SparkAppOptions,
  ) => Awaited<ReturnType<typeof createSparkApp>> | ReturnType<typeof createSparkApp>;
  /**
   * Session-event shaper for --output-format stream-json. Defaults to the
   * bootstrap module's, which is also what the protocol server uses; injectable
   * so a caller that supplies its own `createSparkApp` (tests, embedders) can
   * still stream, since the bootstrap module is not loaded on that path.
   */
  mapSessionEvent?: BootstrapModule["mapSessionEvent"];
  cwd?: () => string;
  env?: CliEnv;
  inspectSkill?: (options: InspectSparkSkillOptions) => ReturnType<typeof inspectSparkSkill>;
  inspectWorkspaceHookTrust?: typeof inspectWorkspaceHookTrust;
  grantWorkspaceHookTrust?: typeof grantWorkspaceHookTrust;
  revokeWorkspaceHookTrustCli?: typeof revokeWorkspaceHookTrustCli;
  inspectCustomCommand?: (
    options: InspectSparkCustomCommandOptions,
  ) => ReturnType<typeof inspectSparkCustomCommand>;
  loginSparkCli?: (options?: LoginSparkCliOptions) => ReturnType<typeof loginSparkCli>;
  loginBigmodelCodingPlan?: (
    options?: LoginBigmodelCodingPlanOptions,
  ) => ReturnType<typeof loginBigmodelCodingPlan>;
  configureCodingPlanApiKey?: (
    options: ConfigureCodingPlanApiKeyOptions,
  ) => ReturnType<typeof configureCodingPlanApiKey>;
  loadDotenv?: (options?: LoadCliDotenvOptions) => DotenvLoadResult;
  prepareSparkTelemetryEnv?: typeof prepareSparkTelemetryEnv;
  projectConfigPath?: string;
  listSessions?: (options: ListSparkSessionsOptions) => ReturnType<typeof listSparkSessions>;
  listCustomCommands?: (
    options: ListSparkCustomCommandsOptions,
  ) => ReturnType<typeof listSparkCustomCommands>;
  loadCustomCommand?: (
    options: InspectSparkCustomCommandOptions,
  ) => ReturnType<typeof loadSparkCustomCommand>;
  // The headless slash route must use the same criterion as the reserved-name gate of the app facade; takes the bootstrap one by default,
  // and the injection point only exists so unit tests need not pull up the whole bootstrap module. See prompt-command.ts.
  isReservedSlashCommandName?: BootstrapModule["isReservedSparkSlashCommandName"];
  listSkills?: (options: ListSparkSkillsOptions) => ReturnType<typeof listSparkSkills>;
  logger?: Logger;
  readClipboardImage?: TuiReadClipboardImage;
  writeClipboardText?: TuiWriteClipboardText;
  resolveLatestSession?: (
    options: ResolveLatestSessionOptions,
  ) => ReturnType<typeof resolveLatestSession>;
  resolveWorkspaceGitBranch?: typeof resolveWorkspaceGitBranch;
  logoutSparkCli?: (options?: LogoutSparkCliOptions) => ReturnType<typeof logoutSparkCli>;
  runForgeProtocolAgent?: (options?: RunForgeProtocolAgentOptions) => Promise<void>;
  runTui?: typeof import("@spark/tui").runTui;
  skipUserConfig?: boolean;
  userConfigPath?: string;
  exitProcess?: (code: number) => void;
  shutdownCleanupTimeoutMs?: number;
  shutdownProcess?: CliShutdownProcess;
  startProcessProviderRegistryRuntime?: typeof startProcessProviderRegistryRuntime;
  shutdownSparkTelemetry?: typeof shutdownSparkTelemetry;
}

export type CliPermissionMode = "build" | "plan" | "edit" | "yolo" | "guarded";
export type CliRuntimeMode = CliPermissionMode | "auto";

export interface CliModeState {
  current?: CliRuntimeMode;
  override?: CliPermissionMode;
}

export interface CliTargetRequest {
  objective: string;
  replaceExisting: boolean;
}

export type ModeCapableApp = Awaited<ReturnType<typeof createSparkApp>> & {
  getMode?: () => CliRuntimeMode;
  setLocale?: (locale: UiLocale) => Promise<{ locale: "en-US" | "zh-CN" }>;
  setMode?: (mode: CliRuntimeMode) => Promise<{ mode: CliRuntimeMode }>;
};

export interface CliResumeRequest {
  continueSession: boolean;
  resumeSessionId?: string;
}
