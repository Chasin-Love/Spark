import {
  bindPrelaunchedElectronSession,
  PrelaunchedElectronOwner,
} from "#e2e/helpers/e2e-prelaunched-electron";
import { startPreinstalledToolsRealFixture } from "#e2e/helpers/preinstalled-tools-real-fixture";
import { startPreinstalledToolsRewriteFixture } from "#e2e/helpers/preinstalled-tools-rewrite-fixture";
import { startPreinstalledToolsFaultFixture } from "#e2e/helpers/preinstalled-tools-fault-fixture";
import {
  startPreinstalledToolsFixture,
  writeEmptyPreinstalledToolsCatalog,
} from "#e2e/helpers/preinstalled-tools-fixture";
import { seedSidebarRichContentFixture } from "./test/e2e/helpers/sidebar-rich-content-fixture.js";
import { createConversationShareMockRoute } from "./test/e2e/helpers/conversation-share-mock-route.js";
import { prepareTtftOtlpFixture } from "./test/e2e/helpers/ttft-otlp-fixture.js";
import { resolveWindowsE2EMobileBrowserExecutable } from "./test/e2e/helpers/e2e-mobile-browser-executable.js";
import {
  loadToolSearchResponses,
  toolSearchResponseStage,
  type ToolSearchRequest,
} from "./test/e2e/helpers/toolsearch-provider.js";
import {
  requestSecurityCaptureMocks,
  recordRequestSecurityCaptureMode,
  requestSecurityWorkerEnv,
  restoreRequestSecurityEndpointEnv,
  requestSecurityClientConfig,
  requestSecurityAgentConfig,
  requestSecuritySpecTimeout,
  startRequestSecurityFixture,
  stopRequestSecurityFixture,
} from "./test/e2e/helpers/request-security-edition/index.js";
import {
  presentationResponse,
  type EntitlementPresentation,
} from "./test/e2e/fixtures/entitlement-presentation.js";
/* eslint-disable max-lines -- The WDIO config needs to centrally maintain Electron, Xvfb, proxy and container demo parameters; splitting it would make the test entry harder to trace. */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { tmpdir, userInfo } from "node:os";
import {
  resolveE2EChromedriverExecutable,
  startE2EChromedriverServer,
} from "./scripts/e2e-chromedriver-server.mjs";
import {
  captureWorkspaceSources,
  withE2ESourceEvidence,
} from "./test/e2e/reporting/e2e-source-evidence.js";
import { config as loadDotenv } from "dotenv";
import {
  PROVIDER_RESPONSIVE_TEAM_NAME,
  buildProviderResponsiveStartBalance,
} from "./test/e2e/fixtures/provider-family-responsive.js";
import {
  findFixtureIndex,
  startUpstreamReplayServer,
  type UpstreamReplayServer,
} from "./test/e2e/helpers/upstream-replay-server.js";
import {
  hasUpstreamCaseLocalReplayFixtureForWorker,
  resolveUpstreamE2EHttpMode,
  resolveUpstreamE2EHttpModeForWorker,
  resolvePluginReplayFixturePaths,
  resolveUpstreamReplayFixturePaths as resolveUpstreamReplayFixturePathsFromContract,
  type UpstreamReplayFixtureMode,
} from "./test/e2e/helpers/upstream-replay-fixture-resolution.js";
import {
  buildE2ERunIdArg,
  buildWindowsTaskkillArgs,
  createWindowsE2EHomeMarkerArg,
  listE2EProcessTreePids,
  waitE2EDelay,
} from "./test/e2e/helpers/e2e-process-cleanup.js";
import {
  collectE2EWebDriverPageHandleCandidates,
  type E2EBrowserTargetInfo,
} from "./test/e2e/helpers/e2e-window-target.js";
import { runE2EBeforeSessionSetup } from "./test/e2e/helpers/e2e-before-session.js";
import {
  PROJECT_UPGRADE_ORDER_SPEC,
  seedProjectUpgradeOrderFixture,
} from "./test/e2e/helpers/project-upgrade-order-fixture.js";
import {
  isNativeKeychainCredentialSpec,
  resolveAskUserQuestionClockScaleForWorker,
  resolveE2ECredentialSecret,
} from "./test/e2e/helpers/e2e-worker-environment.js";
import {
  CODING_PLAN_TEAM_MOCK_BASE_URL_ENV,
  CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV,
  applyCodingPlanTeamMockEnv,
  applyCodingPlanUpgradeMockEnv,
  applyZaiBusinessTeamMockEnv,
  clearCodingPlanTeamMockEnv,
  clearCodingPlanUpgradeMockEnv,
  shouldPrepareCodingPlanTeamMock,
  shouldReuseDesktopE2EBuild,
  isOffPeakTeamPlanSpec,
} from "./test/e2e/helpers/coding-plan-mock-env.js";
import {
  CN_UNLINKED_E2E_ZCODE_JWT,
  buildCnUnlinkedProfileResponse,
} from "./test/e2e/helpers/start-plan-cn-unlinked-fixture.js";
import {
  createCodingPlanDataPlaneResponse,
  dataPlaneResponseHeaders,
  type DataPlaneTurnFixture,
} from "./test/e2e/helpers/coding-plan-data-plane-response.js";
import {
  HIGHSPEED_MOCK_SCENARIO_ENV,
  resolveHighspeedE2EMockScenario,
} from "./test/e2e/helpers/highspeed-mock-env.js";
import { createE2ERendererBridgeRootHooks } from "./test/e2e/helpers/e2e-renderer-bridge-root-hook.js";
import { resetDraftRegenerationResend } from "#e2e/helpers/draft-regeneration-resend";
import { installHookTrustFixture } from "./test/e2e/helpers/hook-trust-fixture.js";
import { installHookTrustWorktreeFixture } from "./test/e2e/helpers/hook-trust-worktree-fixture.js";
import { resolveUpstreamModels } from "./test/e2e/helpers/upstream-recorded-models.js";
import { runMeasuredE2ELifecyclePhase } from "./test/e2e/helpers/e2e-lifecycle-measurement.js";
import { createE2ERunnerFinalizationGuard } from "./test/e2e/helpers/e2e-runner-finalization-guard.js";
import { installHooksLifecycleFixture } from "./test/e2e/helpers/hooks-lifecycle-fixture.js";
import { installStopToolResultsFixture } from "./test/e2e/helpers/stop-tool-results-fixture.js";
import { installBashPrefixPermissionPnpmShim } from "./test/e2e/helpers/bash-prefix-permission-shim.js";
import {
  applyE2EWorkerModelRetryEnv,
  applyE2EWorkerReplayProxyEnv,
  replaceChromeUserDataDirArg,
  resolveE2EWorkerModelStreamIdleTimeoutMs,
  resolveE2EWebDriverRequestLimits,
  resolveE2EWorkerChromiumProfileDir,
  workerSpecsContain,
} from "./test/e2e/helpers/e2e-worker-isolation.js";
import { createE2EStartupCredentialSeed } from "./test/e2e/helpers/e2e-startup-credentials.js";
import { seedRemoteOnboardingFixture } from "./test/e2e/helpers/remote-startup-profile.js";
import {
  installOfficialPluginCacheTemplate,
  prepareOfficialPluginCacheTemplate,
} from "./test/e2e/helpers/official-plugin-cache-prewarm.js";
import { getE2EProviderEndpointEnv } from "#e2e/helpers/e2e-provider-endpoint";
import { prepareOAuthCompletionRaceFixture } from "./test/e2e/helpers/oauth-completion-race-fixture.js";
import { prepareWebRemoteControlAuthGateFixture } from "./test/e2e/helpers/web-remote-control-auth-gate-fixture.js";
import { prepareAccessToken401Fixture } from "./test/e2e/helpers/access-token-401-fixture.js";
import { prepareVoiceInputFixture } from "./test/e2e/helpers/asr-mock-server.js";
import { prepareOfficialMcpAuthRoutingFixture } from "#e2e/helpers/mcp-official-auth-routing-fixture";
import { prepareMcpFailureGuidanceFixture } from "#e2e/helpers/mcp-failure-guidance-fixture";
import { createE2EReplayFixtureVariables } from "./test/e2e/helpers/e2e-runtime-paths.js";
import { stageE2EAppOutput } from "./test/e2e/helpers/e2e-app-output-stage.js";
import {
  ensureSharedSnapshot,
  fileSignature,
  stageE2EAppOutputWithSharedRenderer,
} from "./test/e2e/helpers/e2e-shared-stage-cache.js";
import { withE2EDesktopBuildLock } from "./scripts/ensure-e2e-desktop-build.mjs";
import { PREINSTALLED_ENTRY_SHIM_PROCESS_TIMEOUT_MS } from "./scripts/build-windows-preinstalled-entry-shim.mjs";
import {
  ensureSshRemoteReleaseAssets,
  resolveSshRemoteReleaseScope,
} from "./test/e2e/helpers/e2e-ssh-remote-release-assets.js";
import {
  listSpecsRequiringRemoteRelease,
  REMOTE_RELEASE_DIR_ENV,
} from "./test/e2e/helpers/e2e-remote-release-requirement.js";
import {
  ASK_USER_QUESTION_E2E_CLOCK_SCALE_ENV,
  BUILTIN_MODEL_PROVIDER_IDS,
  BIGMODEL_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "@spark/shared";
import {
  seedPersonalProviderConfig,
  seedPersonalDefaultModelSelection,
  type PersonalProviderConfigSeed,
} from "./test/e2e/helpers/model-provider-restart-config.js";
import {
  DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY,
  startE2ENetworkCaptureProxy,
  type E2ENetworkCaptureProxy,
} from "./test/e2e/helpers/network-capture-proxy.js";
import {
  resetCodingPlanUpgradeMockServer,
  resolveCodingPlanUpgradeMockScenario,
  shouldPrepareCodingPlanUpgradeMockForBuild,
  startCodingPlanUpgradeMockServer,
  type CodingPlanUpgradeMockServer,
} from "./test/e2e/helpers/coding-plan-upgrade-mock-server.js";
import {
  resolveE2EMaxInstances,
  resolveE2EScheduledSpecFiles,
} from "./test/e2e/helpers/e2e-spec-resolution.js";
import {
  MANUAL_REVIEW_SPEC_GLOB,
  hasRequiredSshE2EEnvironment,
  isExplicitE2ESpecSelection,
  resolveEnvironmentGatedFormalSpecExcludes,
} from "./scripts/e2e-formal-spec-selection.mjs";
import {
  applyDynamicWorkflowConfigMockEnv,
  clearDynamicWorkflowConfigMockEnv,
  resolveDynamicWorkflowConfigMockScenario,
  startDynamicWorkflowConfigMockServer,
  type DynamicWorkflowConfigMockServer,
} from "./test/e2e/helpers/dynamic-workflow-config-mock-server.js";
import {
  resolveModelContextBudgetConfigMockScenario,
  startModelContextBudgetConfigMockServer,
  type ModelContextBudgetConfigMockServer,
} from "./test/e2e/helpers/model-context-budget-config-mock-server.js";
import {
  MODEL_PROVIDER_CATALOG_PAYLOAD,
  resolveSubagentLoginCatalogConfigVersion,
  resolveSubagentLoginCatalogPayload,
} from "./test/e2e/helpers/model-provider-catalog-mock-server.js";
import {
  applyClientScenesMockEnv,
  clearClientScenesMockEnv,
  shouldUseClientScenesMock,
  startClientScenesMockServer,
  type ClientScenesMockServer,
} from "./test/e2e/helpers/client-scenes-mock-server.js";
import {
  resolvePluginCdnZipMarketplaceLastUpdated,
  seedPluginCdnZipMarketplaceFixture,
  shouldUsePluginCdnZipMarketplaceFixture,
  startPluginCdnZipFixtureServer,
  stopPluginCdnZipFixtureServer,
  type PluginCdnZipFixtureServer,
} from "./test/e2e/helpers/plugin-cdn-zip-marketplace.js";
import { E2EFailureArtifactCollector } from "./test/e2e/reporting/e2e-failure-artifacts.js";
import {
  classifyError,
  createE2EReporter,
  isSkippedWdioStatus,
  resolveWdioTestStatus,
} from "./test/e2e/reporting/e2e-reporting.js";
import type { E2ELifecyclePhase } from "./test/e2e/reporting/e2e-reporting-types.js";
import {
  DEFAULT_E2E_ELECTRON_INSTALL_TIMEOUT_MS,
  resolveE2EElectronBinary,
} from "./test/e2e/helpers/e2e-electron-binary.js";
import {
  CONTEXT_WINDOW_COLD_RESUME_MAX_TOKENS,
  CONTEXT_WINDOW_COLD_RESUME_MAX_OUTPUT_TOKENS,
  CONTEXT_WINDOW_COLD_RESUME_MODEL_ID,
  CONTEXT_WINDOW_COLD_RESUME_PROVIDER_ID,
  CONTEXT_WINDOW_COLD_RESUME_PROVIDER_NAME,
  seedProviderReadinessHistoryFixture,
} from "./test/e2e/helpers/provider-readiness-history-fixture.js";
import {
  PASSIVE_AGENT_STARTUP_SCENARIO,
  SMALL_AGENT_WARMUP_SCENARIO,
  seedPassiveAgentStartupWorkspaces,
} from "./test/e2e/helpers/passive-agent-startup-fixture.js";
import { seedSessionHistoryFirstFixture } from "./test/e2e/helpers/session-history-first-fixture.js";
import { seedTaskIndexRowAuthorityFixture } from "./test/e2e/helpers/task-list-row-authority-fixture.js";
import { seedDeleteAllArchivedTasksFixture } from "./test/e2e/helpers/delete-all-archived-tasks-fixture.js";
import { seedTaskTitleMarqueeFixture } from "./test/e2e/helpers/task-title-marquee-fixture.js";
import { seedAppUsageE2EFixture } from "./test/e2e/helpers/usage-stats-app-usage-fixture.js";

const DESKTOP_DIR = import.meta.dirname;
const execFileAsync = promisify(execFile);
const REPO_ROOT = resolve(DESKTOP_DIR, "../..");
const E2E_ELECTRON_SERVICE_MODULE_PATH = resolve(
  DESKTOP_DIR,
  "test/e2e/helpers/e2e-electron-service.ts",
);
const E2E_LOCAL_ENV_FILES = [
  resolve(DESKTOP_DIR, ".env.e2e.local"),
  resolve(REPO_ROOT, ".env.e2e.local"),
  // The repo no longer provides a shared key: .env.e2e.local.example only lists variable names with values left empty, and is not read as a fallback.
];
// Bug root cause: the Electron binary preflight once ran before the local E2E env was loaded, so the missing-package fix bypassed mirror,
// proxy, certificate and cache configuration. All runner initialization that reads process.env must come after this call.
loadE2ELocalEnv();
let preinstalledToolsFixture: Awaited<ReturnType<typeof startPreinstalledToolsFixture>> | undefined;
const BUILD_DESKTOP_AGENT_SCRIPT = resolve(REPO_ROOT, "scripts/build-desktop-agent-cli.mjs");
const SPARK_CLI_ENTRYPOINT = resolve(REPO_ROOT, "apps/spark-cli/packages/cli/dist/spark.cjs");
const E2E_HOME_DIR = resolve(
  process.env.SPARK_E2E_HOME_DIR?.trim() ||
    // Fix reason: multiple concurrent local WDIO runs clean up the default .e2e-home from each other, causing white-screen windows,
    // broken DevTools links or login-page wait failures; the default path stays compatible, and explicit isolation is allowed when debugging.
    resolve(DESKTOP_DIR, ".e2e-home"),
);
const E2E_PACKAGED_APP_BINARY_PATH = process.env.SPARK_E2E_PACKAGED_APP_PATH?.trim()
  ? resolve(process.env.SPARK_E2E_PACKAGED_APP_PATH)
  : null;
// Directory isolation has been rolled back: all Desktop E2E keeps using the historical ~/.spark layout.
const E2E_STORAGE_ROOT = resolve(E2E_HOME_DIR, ".spark");
const E2E_APP_CONFIG_DIR = resolve(E2E_STORAGE_ROOT, "v2");
const E2E_APP_SETTINGS_FILE = resolve(E2E_APP_CONFIG_DIR, "setting.json");
const E2E_APP_CREDENTIALS_FILE = resolve(E2E_APP_CONFIG_DIR, "credentials.json");
const E2E_APP_PROVIDER_CONFIG_FILE = resolve(E2E_APP_CONFIG_DIR, "provider_config.json");
// The staged Electron app only has main/host/renderer artifacts and does not carry repo-level config/provider.
// If Host derived the bundled config from app.getAppPath(), after a restart it would treat a nonexistent path as the
// bundled release, and model config initialization would fail outright. E2E explicitly injects the same read-only baseline; off-peak
// specs override it in startOffPeakE2EMock with a case-local file that carries the mock endpoint.
const E2E_DEFAULT_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = resolve(
  REPO_ROOT,
  "config/provider/zcode-builtin.json",
);
const INITIAL_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE =
  process.env.SPARK_BUILTIN_PROVIDER_CONFIG_FILE?.trim();
const E2E_OFFPEAK_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = resolve(
  REPO_ROOT,
  ".cache/desktop-e2e-provider-config/official-offpeak-mock.json",
);
const E2E_AGENTS_STATE_FILE = resolve(E2E_APP_CONFIG_DIR, "agents-state.json");
const E2E_CLI_CONFIG_DIR = resolve(E2E_STORAGE_ROOT, "cli");
const E2E_CLI_CONFIG_FILE = resolve(E2E_CLI_CONFIG_DIR, "config.json");
const E2E_CLI_AGENTS_DIR = resolve(E2E_CLI_CONFIG_DIR, "agents");
const E2E_USER_AGENTS_DIR = resolve(E2E_STORAGE_ROOT, "agents");
const E2E_NETWORK_CAPTURE_DIR = resolve(
  process.env.SPARK_E2E_NETWORK_CAPTURE_DIR?.trim() ||
    // Fix reason: beforeSession clears .e2e-home; the capture proxy's CA must be placed
    // outside the reset scope, otherwise the agent hits ENOENT when reading httpProxyCaCertPath.
    resolve(DESKTOP_DIR, ".e2e-network-capture"),
);
const E2E_CERT_CACHE_ROOT =
  process.env.SPARK_E2E_CERT_CACHE_DIR?.trim() || resolve(REPO_ROOT, ".cache");
const E2E_NETWORK_CAPTURE_CA_DIR = resolve(E2E_CERT_CACHE_ROOT, "desktop-e2e-network-capture-ca");
const E2E_CODING_PLAN_DATA_PLANE_CA_DIR = resolve(
  E2E_CERT_CACHE_ROOT,
  "desktop-e2e-coding-plan-data-plane-ca",
);
const E2E_BROWSER_DRIVER_CACHE_DIR = resolve(REPO_ROOT, ".cache/wdio-browser-drivers");
const DESKTOP_BUILD_OUTPUT_DIR = resolve(DESKTOP_DIR, "out");
const DESKTOP_BUILD_ENTRY_POINT = resolve(DESKTOP_BUILD_OUTPUT_DIR, "main/index.js");
const E2E_RENDERER_ASSETS_DIR = resolve(DESKTOP_DIR, "out/renderer/assets");
const UPSTREAM_CAPTURE_ARTIFACT_PATH = resolve(E2E_NETWORK_CAPTURE_DIR, "upstream-provider.json");
const CODING_PLAN_DATA_PLANE_ARTIFACT_PATH = resolve(
  E2E_NETWORK_CAPTURE_DIR,
  "coding-plan-data-plane.json",
);
const E2E_PROVIDER_RUNTIME_FILE = resolve(E2E_NETWORK_CAPTURE_DIR, "upstream-runtime.json");
const UPSTREAM_REPLAY_FIXTURE_ROOT = resolve(DESKTOP_DIR, "test/e2e/fixtures/upstream");
const UPSTREAM_COMMON_REPLAY_FIXTURE_PATH = resolve(UPSTREAM_REPLAY_FIXTURE_ROOT, "common.json");
const UPSTREAM_CONVERSATION_SESSION_REPLAY_FIXTURE_DIR = resolve(
  UPSTREAM_REPLAY_FIXTURE_ROOT,
  "conversation-session",
);
const UPSTREAM_CONVERSATION_SESSION_CASE_MANIFEST_DIR = resolve(
  DESKTOP_DIR,
  "test/e2e/fixtures/cases/conversation-session",
);
const LEGACY_UPSTREAM_REPLAY_FIXTURE_PATHS = [
  resolve(UPSTREAM_REPLAY_FIXTURE_ROOT, "provider-conversation-tool-cross-product.json"),
  resolve(UPSTREAM_REPLAY_FIXTURE_ROOT, "provider-basic.json"),
];
const UPSTREAM_CAPTURE_RESPONSE_PREVIEW_BYTES = 8 * 1024 * 1024;
const UPSTREAM_CAPTURE_RESPONSE_CHUNK_TIMELINE_BYTES = 16 * 1024 * 1024;
const E2E_ELECTRON_INSTALL_TIMEOUT_MS =
  readPositiveIntegerEnv("SPARK_E2E_ELECTRON_INSTALL_TIMEOUT_MS") ??
  DEFAULT_E2E_ELECTRON_INSTALL_TIMEOUT_MS;
const ELECTRON_APP_BINARY_PATH =
  E2E_PACKAGED_APP_BINARY_PATH ??
  resolveE2EElectronBinary({
    desktopDir: DESKTOP_DIR,
    environment: process.env,
    installTimeoutMs: E2E_ELECTRON_INSTALL_TIMEOUT_MS,
    repoRoot: REPO_ROOT,
  });
const UPSTREAM_PROVIDER_SPEC = "./test/e2e/infrastructure/smoke/upstream-provider.test.ts";
const PLUGIN_NO_GIT_GITHUB_ARCHIVE_SPEC = "plugin-no-git-github-archive.test.ts";
const GIT_COMMIT_DIALOG_UI_FLOW_SPEC = "git-commit-dialog-ui-flow.test.ts";
const OAUTH_CREDENTIAL_RECOVERY_SPEC = "oauth-credential-recovery.test.ts";
const JWT_EXPIRY_REAUTHENTICATION_SPEC = "jwt-expiry-reauthentication.test.ts";
const AGENT_ALWAYS_BACKGROUND_SPEC = "conversation-session-agent-always-background.test.ts";
const SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_SPEC =
  "subagent-coding-plan-login-catalog-stale.test.ts";
const SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE = "subagent-login-catalog-stale";
const SUBAGENT_CODING_PLAN_OAUTH_FLOW_ID = "e2e-subagent-bigmodel-flow";
const SUBAGENT_CODING_PLAN_OAUTH_STATE = "e2e-subagent-bigmodel-state";
const PROVIDER_READINESS_AGENT_STARTUP_SPEC = "provider-readiness-agent-startup.test.ts";
const CONTEXT_WINDOW_COLD_RESUME_SPEC = "conversation-session-context-window-cold-resume.test.ts";
const PASSIVE_AGENT_STARTUP_SPEC = "workspace-passive-agent-startup.test.ts";
const AGENT_WARMUP_LIFECYCLE_SPEC = "workspace-agent-warmup-lifecycle.test.ts";
const AGENT_WARMUP_SMALL_SET_SPEC = "workspace-agent-warmup-small-set.test.ts";
const PROVIDER_SAVE_DORMANT_AGENT_SPEC = "workspace-provider-save-dormant-agent.test.ts";
const MODEL_PROVIDER_REGRESSION_GAPS_SPEC =
  "conversation-session-model-provider-regression-gaps.test.ts";
// Only borrow this fixture's "multiple workspaces restored" startup state to do workspace switching; agent warmup behavior is not asserted.
const BROWSER_CROSS_WORKSPACE_CLOSE_SPEC = "browser-tab-close-cross-workspace.test.ts";
const BROWSER_CROSS_WORKSPACE_ATTACHMENT_SPEC =
  "browser-tab-attachment-restore-cross-workspace.test.ts";
const WORKSPACE_REMOVAL_RUNTIME_RELEASE_SPEC = "workspace-removal-runtime-release.test.ts";
// Agent Browser Use conversation + two restored workspaces: verify that after a tab closes, leftover shells of other workspaces leave no audible guest.
const BROWSER_USE_AGENT_TAB_CLOSED_RESIDUAL_GUEST_SPEC =
  "conversation-session-browser-use-agent-tab-closed-residual-guest.test.ts";
const AGENT_WARMUP_FIXTURE_SPECS = [
  PASSIVE_AGENT_STARTUP_SPEC,
  AGENT_WARMUP_LIFECYCLE_SPEC,
  AGENT_WARMUP_SMALL_SET_SPEC,
  PROVIDER_SAVE_DORMANT_AGENT_SPEC,
  BROWSER_CROSS_WORKSPACE_CLOSE_SPEC,
  BROWSER_CROSS_WORKSPACE_ATTACHMENT_SPEC,
  BROWSER_USE_AGENT_TAB_CLOSED_RESIDUAL_GUEST_SPEC,
  WORKSPACE_REMOVAL_RUNTIME_RELEASE_SPEC,
  MODEL_PROVIDER_REGRESSION_GAPS_SPEC,
] as const;
/** For specs that only need two workspaces; use the small scenario to seed 7 fewer directories. */
const SMALL_AGENT_WARMUP_SPECS = [
  AGENT_WARMUP_SMALL_SET_SPEC,
  BROWSER_CROSS_WORKSPACE_CLOSE_SPEC,
  BROWSER_CROSS_WORKSPACE_ATTACHMENT_SPEC,
  BROWSER_USE_AGENT_TAB_CLOSED_RESIDUAL_GUEST_SPEC,
  WORKSPACE_REMOVAL_RUNTIME_RELEASE_SPEC,
  MODEL_PROVIDER_REGRESSION_GAPS_SPEC,
] as const;
const TASK_INDEX_ROW_AUTHORITY_SPEC = "conversation-session-task-index-row-authority.test.ts";
const TASK_TITLE_MARQUEE_SPEC = "conversation-session-task-title-marquee.test.ts";
const GIT_REVIEW_ENTRY_SPEC = "conversation-session-git-review-entry.test.ts";
const WINDOWS_AGENT_METRIC_PROBE_ABSENCE_SPEC = "windows-agent-metric-probe-absence.test.ts";
const HOOKS_LIFECYCLE_SPEC = "conversation-session-hooks-lifecycle.test.ts";
const HOOK_TRUST_SPEC = "conversation-session-hook-trust.test.ts";
const HOOK_TRUST_WORKTREE_SPEC = "conversation-session-hook-trust-worktree.test.ts";
const E2E_PROVIDER_ID = "e2e-upstream";
const E2E_PROVIDER_ALTERNATE_PROVIDER_ID = "e2e-upstream-alt";
const E2E_PROVIDER_ALTERNATE_PROVIDER_NAME = "Upstream E2E Alt";
// The model name is controlled by E2E_PROVIDER_MODEL / E2E_PROVIDER_SECONDARY_MODEL; when unset, the replay fixture's recorded model is used.
const { model: E2E_PROVIDER_MODEL, secondaryModel: E2E_PROVIDER_SECONDARY_MODEL } =
  resolveUpstreamModels();
const SUBAGENT_PROVIDER_REGISTRY_COLD_START_SPEC =
  "conversation-session-subagent-provider-registry-cold-start.test.ts";
const BUILT_IN_SUBAGENT_MODEL_OVERRIDES_SPEC =
  "conversation-session-built-in-subagent-model-overrides.test.ts";
const SETTINGS_SUBAGENT_CREATE_EDIT_PERSISTENCE_SPEC =
  "settings-subagent-create-edit-persistence.test.ts";
const SUBAGENT_REASONING_AGENT_NAME = "e2e-reasoning-reviewer";
const SUBAGENT_RUNTIME_CATALOG_REASONING_SPEC =
  "conversation-session-subagent-runtime-catalog-reasoning.test.ts";
const SUBAGENT_RUNTIME_CATALOG_PROVIDER_ID = "e2e-claude-runtime-catalog";
const SUBAGENT_RUNTIME_CATALOG_PROVIDER_NAME = "Claude Runtime Catalog E2E";
const SUBAGENT_RUNTIME_CATALOG_MODEL = "claude-opus-4-8";
const SUBAGENT_RUNTIME_CATALOG_AGENT_NAME = "e2e-claude-catalog-reviewer";
const OFFPEAK_SUBAGENT_MODEL_INHERITANCE_SPEC =
  "conversation-session-offpeak-subagent-model-inheritance.test.ts";
const OFFPEAK_INVALID_TICKET_SPEC = "conversation-session-off-peak-invalid-ticket.test.ts";
const MODEL_PROVIDER_PLAN_SURFACE_SPEC = "conversation-session-model-provider-plan-surface.test.ts";
const SUBAGENT_TEAM_SCOPE_SPEC = "conversation-session-subagent-team-scope.test.ts";
const TOOL_ERROR_SURFACE_SPEC = "conversation-session-tool-error-surface.test.ts";
const MODEL_OUTPUT_TOKEN_BUDGET_SPEC = "conversation-session-model-output-token-budget.test.ts";
const MODEL_OUTPUT_TOKEN_PREFLIGHT_SPEC = "conversation-session-model-output-token-preflight";
const OUTPUT_LIMIT_CONTINUE_MARKDOWN_PROTOCOLS_SPEC =
  "conversation-session-output-limit-continue-markdown-protocols.test.ts";
const SUBAGENT_PROVIDER_REGISTRY_AGENT_NAME = "e2e-provider-registry-reviewer";
const TOOL_ERROR_SURFACE_STALE_AGENT_NAME = "e2e-stale-error-reviewer";
const TOOL_ERROR_SURFACE_HEALTHY_AGENT_NAME = "e2e-healthy-error-reviewer";
// The upstream provider address comes from E2E_PROVIDER_BASE_URL; the repo hardcodes no provider; it is only needed when capture mode reaches the real upstream.
// Replay mode uses the local replay server, and the address actually in effect is passed to each test process via E2E_PROVIDER_RUNTIME_BASE_URL.
const E2E_PROVIDER_UPSTREAM_BASE_URL = process.env.E2E_PROVIDER_BASE_URL?.trim() ?? "";
const E2E_PROVIDER_REPLAY_API_KEY = "e2e-fixture-key";
const CODING_PLAN_MODEL_SSE_BODY =
  'event: message_start\ndata: {"type":"message_start","message":{"id":"coding-plan-e2e","type":"message","role":"assistant","content":[],"model":"glm-e2e","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":128,"output_tokens":0}}}\n\n' +
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"coding-plan-e2e-ok"}}\n\n' +
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n' +
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":12}}\n\n' +
  'event: message_stop\ndata: {"type":"message_stop"}\n\n';
const codingPlanDefaultDataPlaneResponse = createCodingPlanDataPlaneResponse(null, {
  fallbackBody: CODING_PLAN_MODEL_SSE_BODY,
  title: { id: "coding-plan-e2e-title", text: '{"title":"Coding Plan E2E"}' },
});
const E2E_AUTH_PROVIDER_ID = "zai";
const E2E_AUTH_TOKEN = "e2e-oauth-token";
const E2E_USER_PROFILE = {
  displayName: "ZCode E2E",
  id: "zcode-e2e-user",
  username: "zcode-e2e-user",
};
const GLM_HIGHSPEED_E2E_PROVIDER_ID = "e2e-glmhighspeed";
const GLM_HIGHSPEED_E2E_MODEL = "glm-5.1-highspeed";
const GLM_HIGHSPEED_E2E_BASE_URL = "https://open.bigmodel.cn/api";
const BIGMODEL_GLM53_E2E_PROVIDER_ID = "e2e-bigmodel-glm53";
const BIGMODEL_GLM53_E2E_MODEL = "GLM-5.3";
const BIGMODEL_GLM53_E2E_BASE_URL = "https://open.bigmodel.cn/api";
const STAGING_MODEL_E2E_PROVIDER_ID = "e2e-staging-model";
const STAGING_MODEL_E2E_MODEL = "glm-5.2";
const STAGING_MODEL_E2E_BASE_URL = "https://open.bigmodel.cn/api";
const E2E_PROVIDER_PRESETS = {
  env: {
    apiKeyEnvNames: ["E2E_PROVIDER_API_KEY"],
    baseUrl: E2E_PROVIDER_UPSTREAM_BASE_URL,
    expectedHost: readUpstreamBaseUrlPart("host"),
    expectedProtocol: readUpstreamBaseUrlPart("protocol"),
    model: E2E_PROVIDER_MODEL,
    providerId: E2E_PROVIDER_ID,
    providerName: "Upstream E2E",
    thoughtLevel: "high",
  },
  glmhighspeed: {
    apiKeyEnvNames: [
      "GLM_HIGHSPEED_E2E_API_KEY",
      "BIGMODEL_API_KEY",
      "ZHIPUAI_API_KEY",
      "E2E_PROVIDER_API_KEY",
    ],
    baseUrl: GLM_HIGHSPEED_E2E_BASE_URL,
    expectedHost: "open.bigmodel.cn",
    expectedProtocol: "https",
    model: GLM_HIGHSPEED_E2E_MODEL,
    providerId: GLM_HIGHSPEED_E2E_PROVIDER_ID,
    providerName: "GLM Highspeed E2E",
    thoughtLevel: "",
  },
  bigmodel53: {
    apiKeyEnvNames: ["BIGMODEL_GLM53_E2E_API_KEY"],
    baseUrl: BIGMODEL_GLM53_E2E_BASE_URL,
    expectedHost: "open.bigmodel.cn",
    expectedProtocol: "https",
    model: BIGMODEL_GLM53_E2E_MODEL,
    providerId: BIGMODEL_GLM53_E2E_PROVIDER_ID,
    providerName: "BigModel GLM-5.3 E2E",
    thoughtLevel: "",
  },
  stagingmodel: {
    apiKeyEnvNames: ["STAGING_MODEL_E2E_API_KEY"],
    baseUrl: STAGING_MODEL_E2E_BASE_URL,
    expectedHost: "open.bigmodel.cn",
    expectedProtocol: "https",
    model: STAGING_MODEL_E2E_MODEL,
    providerId: STAGING_MODEL_E2E_PROVIDER_ID,
    providerName: "stagingModel",
    thoughtLevel: "",
  },
} as const;
type E2EProviderPresetName = keyof typeof E2E_PROVIDER_PRESETS;
const upstreamE2EContextWindowOverride = readPositiveIntegerEnv(
  "SPARK_E2E_UPSTREAM_CONTEXT_WINDOW",
);
const upstreamE2EMaxOutputTokensOverride = readPositiveIntegerEnv(
  "SPARK_E2E_UPSTREAM_MAX_OUTPUT_TOKENS",
);
const DESKTOP_PACKAGE_JSON = JSON.parse(
  readFileSync(resolve(DESKTOP_DIR, "package.json"), "utf-8"),
) as { devDependencies?: Record<string, string> };
const ELECTRON_VERSION = DESKTOP_PACKAGE_JSON.devDependencies?.electron ?? "";
let e2eChromedriverServer: Awaited<ReturnType<typeof startE2EChromedriverServer>> | undefined;
const PNPM_COMMAND = "pnpm";
const E2E_ELECTRON_APP_QUIT_TIMEOUT_MS =
  readPositiveIntegerEnv("SPARK_E2E_ELECTRON_APP_QUIT_TIMEOUT_MS") ?? 1000;
const E2E_ELECTRON_FORCE_KILL_GRACE_MS =
  readPositiveIntegerEnv("SPARK_E2E_ELECTRON_FORCE_KILL_GRACE_MS") ?? 3000;
const E2E_RENDERER_BRIDGE_PREFLIGHT_TIMEOUT_MS =
  readPositiveIntegerEnv("SPARK_E2E_RENDERER_BRIDGE_PREFLIGHT_TIMEOUT_MS") ?? 15000;
const E2E_RUNNER_FORCE_EXIT_TIMEOUT_MS =
  readPositiveIntegerEnv("SPARK_E2E_RUNNER_FORCE_EXIT_TIMEOUT_MS") ?? 5000;
const E2E_RUNNER_FINALIZATION_GUARD_TIMEOUT_MS =
  readPositiveIntegerEnv("SPARK_E2E_RUNNER_FINALIZATION_GUARD_TIMEOUT_MS") ?? 30000;
const E2E_FAILURE_ARTIFACT_COLLECTION_TIMEOUT_MS = Math.min(
  readPositiveIntegerEnv("SPARK_E2E_FAILURE_ARTIFACT_COLLECTION_TIMEOUT_MS") ?? 60_000,
  5 * 60_000,
);
const E2E_WEBDRIVER_REQUEST_LIMITS = resolveE2EWebDriverRequestLimits({
  retryCount: process.env.SPARK_E2E_WEBDRIVER_REQUEST_RETRY_COUNT,
  timeoutMs: process.env.SPARK_E2E_WEBDRIVER_REQUEST_TIMEOUT_MS,
});
const E2E_HOME_REMOVE_RETRY_DELAYS_MS = [200, 500, 1000, 2000, 3000, 5000, 8000];
const HOST_HOME_DIR = process.env.HOME?.trim();
const HOST_USERPROFILE_DIR = process.env.USERPROFILE?.trim();

interface E2ERendererBridgePreflightResult {
  bridgeMethods: Record<string, boolean>;
  candidateHandles: string[];
  currentHandle: string | null;
  documentReadyState: string | null;
  handle: string | null;
  handles: string[];
  hasSessionBridge: boolean;
  missingBridgeMethods: string[];
  missingStateMethods: string[];
  ok: boolean;
  reason: string;
  stateMethods: Record<string, boolean>;
  targets: E2EBrowserTargetInfo[];
  url: string | null;
}

const E2E_RENDERER_BRIDGE_REQUIRED_BRIDGE_METHODS = ["getState", "setState", "subscribe"];
// Fix reason: the V4 store has removed the old renderer-local queue/message/stop injection methods; the global preflight
// continuing to require them would misjudge a healthy renderer as an infrastructure failure before formal V4 cases run.
const E2E_RENDERER_BRIDGE_REQUIRED_STATE_METHODS = [
  "getWorkspaceState",
  "setSlashCommands",
  "setTaskRuntimeState",
  "upsertOptimisticTaskListItem",
];

const requestedE2ESpecs = readRequestedE2ESpecs();
const requestedE2EExcludeSpecs = readRequestedE2EExcludeSpecs();
const configuredModelRetryMaxRetries = process.env.SPARK_MODEL_RETRY_MAX_RETRIES;
const configuredE2EWorkerNetworkEnv = {
  httpProxy: process.env.SPARK_HTTP_PROXY,
  noProxy: process.env.SPARK_NO_PROXY,
};
const upstreamProviderSpecRequested = process.argv
  .concat(requestedE2ESpecs)
  .some((arg) => arg.includes("upstream-provider.test.ts"));
const manualReviewSpecRequested = process.argv
  .concat(requestedE2ESpecs)
  .some((arg) => arg.replaceAll("\\", "/").includes("/manual-review/"));
const manualReviewE2E =
  process.env.SPARK_E2E_MANUAL_REVIEW?.trim() === "1" || manualReviewSpecRequested;
if (manualReviewE2E) {
  process.env.SPARK_E2E_MANUAL_REVIEW = "1";
}
const manualReviewHoldMs = readPositiveIntegerEnv("SPARK_E2E_MANUAL_REVIEW_HOLD_MS") ?? 0;
const REQUESTED_UPSTREAM_HTTP_MODE_ENV = "SPARK_E2E_REQUESTED_UPSTREAM_HTTP_MODE";
const requestedUpstreamE2EHttpMode =
  process.env[REQUESTED_UPSTREAM_HTTP_MODE_ENV] !== undefined
    ? process.env[REQUESTED_UPSTREAM_HTTP_MODE_ENV]?.trim() || undefined
    : process.env.E2E_PROVIDER_HTTP_MODE?.trim() || undefined;
const requestedAskUserQuestionClockScale =
  process.env[ASK_USER_QUESTION_E2E_CLOCK_SCALE_ENV]?.trim() || undefined;
let upstreamE2EHttpMode = readUpstreamE2EHttpMode();
const e2eProviderPresetName = readE2EProviderPresetName();
const e2eProviderPreset = E2E_PROVIDER_PRESETS[e2eProviderPresetName];
const containerE2E = process.env.SPARK_E2E_CONTAINER === "1";
const configuredE2ESpecs =
  requestedE2ESpecs.length > 0
    ? requestedE2ESpecs
    : manualReviewE2E
      ? [MANUAL_REVIEW_SPEC_GLOB]
      : upstreamProviderSpecRequested
        ? [UPSTREAM_PROVIDER_SPEC]
        : ["./test/e2e/**/*.test.ts"];
// Pre-scheduling validation: workers share .e2e-home and the account mock, so only serial is supported (see resolveE2EMaxInstances).
const e2eMaxInstances = resolveE2EMaxInstances(process.env);
const pluginNoGitGitHubArchiveE2E = configuredE2ESpecs.some((spec) =>
  spec.includes(PLUGIN_NO_GIT_GITHUB_ARCHIVE_SPEC),
);
const e2eReporter = createE2EReporter({
  repoRoot: REPO_ROOT,
  desktopDir: DESKTOP_DIR,
  requestedSpecs: requestedE2ESpecs,
  containerE2E,
});
const e2eRunnerFinalizationGuard = createE2ERunnerFinalizationGuard({
  onTimeout: forceFinalizeE2ERunnerFromGuard,
  timeoutMs: E2E_RUNNER_FINALIZATION_GUARD_TIMEOUT_MS,
});
const E2E_RUN_ID = process.env.SPARK_E2E_RUN_ID?.trim();
if (!E2E_RUN_ID) {
  throw new Error("[e2e] SPARK_E2E_RUN_ID missing after reporter initialization");
}
const E2E_RUN_CACHE_DIR = resolve(DESKTOP_DIR, ".e2e-cache", E2E_RUN_ID);
const E2E_APP_OUTPUT_DIR = resolve(E2E_RUN_CACHE_DIR, "app");
// When a build is reused (test pool, CI sub-shards), the desktop artifacts and CLI stay unchanged for the whole round: the renderer and official plugin cache templates are keyed by content signature
// and prepared only once, then later batches use them directly (see test/e2e/helpers/e2e-shared-stage-cache.ts). On-site builds, source evidence,
// official packages and SPARK_E2E_SHARED_STAGE=0 keep one copy per runId.
const E2E_SHARED_STAGE_DIR = resolve(DESKTOP_DIR, ".e2e-cache", "shared");
// Only look at environment variables the launcher and worker processes certainly share: the worker must also compute the same template path.
// Do not use shouldReuseDesktopE2EBuild: it also looks at the mock port that onPrepare hands to workers only later, so the two sides would compute different results.
const E2E_SHARED_STAGE =
  process.env.SPARK_E2E_SKIP_BUILD === "1" &&
  process.env.SPARK_E2E_SKIP_AGENT_BUILD === "1" &&
  process.env.SPARK_E2E_SOURCE_EVIDENCE !== "1" &&
  process.env.SPARK_E2E_SHARED_STAGE !== "0" &&
  !E2E_PACKAGED_APP_BINARY_PATH;
const E2E_SHARED_PLUGIN_CACHE_KEY = E2E_SHARED_STAGE ? fileSignature(SPARK_CLI_ENTRYPOINT) : null;
const E2E_OFFICIAL_PLUGIN_CACHE_TEMPLATE_HOME = E2E_SHARED_PLUGIN_CACHE_KEY
  ? resolve(E2E_SHARED_STAGE_DIR, "official-plugin-cache", E2E_SHARED_PLUGIN_CACHE_KEY)
  : resolve(E2E_RUN_CACHE_DIR, "official-plugin-cache-home");
const E2E_APP_ENTRY_POINT = resolve(E2E_APP_OUTPUT_DIR, "main/index.js");
const E2E_APP_RENDERER_ASSETS_DIR = resolve(E2E_APP_OUTPUT_DIR, "renderer/assets");
const E2E_REMOTE_ASSET_VERSION = String(
  (
    JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf-8")) as {
      version?: string;
    }
  ).version ?? "",
).trim();
const E2E_REMOTE_RELEASE_SOURCE_DIR = resolve(
  DESKTOP_DIR,
  "mock-cdn",
  "releases",
  E2E_REMOTE_ASSET_VERSION,
);
const E2E_REMOTE_RELEASE_OUTPUT_DIR = resolve(
  E2E_RUN_CACHE_DIR,
  "mock-cdn",
  "releases",
  E2E_REMOTE_ASSET_VERSION,
);
const E2E_CHROMIUM_USER_DATA_ROOT_DIR = resolve(E2E_RUN_CACHE_DIR, "chromium-profiles");
const containerChromeArgs = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu",
  "--ozone-platform=x11",
  "--window-size=1440,1000",
];

process.env.HOME = E2E_HOME_DIR;
process.env.USERPROFILE = E2E_HOME_DIR;
process.env.SPARK_E2E_HOME_DIR = E2E_HOME_DIR;
process.env.SPARK_E2E_RUN_ID = E2E_RUN_ID;
process.env.SPARK_DATA_BASE_DIR = E2E_HOME_DIR;
process.env.SPARK_DESKTOP_APPLICATION_NAME = "ZCode E2E";
process.env.SPARK_DESKTOP_HOME_DIR = E2E_HOME_DIR;
process.env.SPARK_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA = "1";
// Fix reason: a shell launched from the Spark client carries the app's own environment (SPARK_ENV=production,
// SPARK_BASE_URL=https://zcode.z.ai). onPrepare's agent build reads them and bakes them into the artifact,
// making E2E hit the production domain, ignore the endpoint in settings, and the fixture mock server receive no requests.
// Normalization for the desktop package is done inside ensure-e2e-desktop-build; here we keep the WDIO-side build chain consistent.
process.env.SPARK_ENV = "test";
delete process.env.SPARK_BASE_URL;
delete process.env.SPARK_RUNTIME_ENV;
// Bugfix: the renderer E2E store bridge can only be opened explicitly by the WDIO process, so a SPARK_ENV=test product test environment does not expose a global mutable store.
process.env.VITE_ZCODE_E2E_STORE_BRIDGE = "1";
// Bugfix: the e2e session's debug port is managed by Chromedriver; disable the main process's dev-mode fixed 9229,
// avoiding a blank window and a hang at session creation after a conflict with a locally open Spark Dev.
process.env.SPARK_DISABLE_FIXED_REMOTE_DEBUGGING_PORT = "1";
// Fix reason: the Windows CI runner has no Chrome installed, so the mobile Web cases' `channel: "chrome"` launch fails;
// when not explicitly configured it falls back to local Chrome/Edge, and workers inherit this variable so no spec needs separate handling.
if (process.platform === "win32" && !process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE?.trim()) {
  const mobileBrowserExecutable = resolveWindowsE2EMobileBrowserExecutable();
  if (mobileBrowserExecutable) {
    process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE = mobileBrowserExecutable;
  }
}

let upstreamCaptureProxy: E2ENetworkCaptureProxy | null = null;
let upstreamReplayServer: UpstreamReplayServer | null = null;
let codingPlanTeamMockServer: Server | null = null;
let offPeakTeamGateway: { port: number; origin: string; close(): Promise<void> } | null = null;
let codingPlanTeamMockBaseUrl = "";
let codingPlanDataPlaneProxy: E2ENetworkCaptureProxy | null = null;
let codingPlanUpgradeMockServer: CodingPlanUpgradeMockServer | null = null;
let modelContextBudgetConfigMockServer: ModelContextBudgetConfigMockServer | null = null;
let dynamicWorkflowConfigMockServer: DynamicWorkflowConfigMockServer | null = null;
let clientScenesMockServer: ClientScenesMockServer | null = null;
let stopOAuthCompletionRaceFixture: (() => Promise<void>) | null = null;
let stopTtftOtlpFixture: (() => Promise<void>) | null = null;
let stopWebRemoteControlAuthGateFixture: (() => Promise<void>) | null = null;
let stopAccessToken401Fixture: (() => Promise<void>) | null = null;
let stopVoiceInputFixture: (() => Promise<void>) | null = null;
let stopOfficialMcpAuthRoutingFixture: (() => Promise<void>) | null = null;
let stopMcpFailureGuidanceFixture: (() => Promise<void>) | null = null;
let pluginCdnZipFixtureServer: PluginCdnZipFixtureServer | null = null;
let upstreamE2EBaseUrl: string = e2eProviderPreset.baseUrl;
let e2eRunnerExitWatchdog: ReturnType<typeof setTimeout> | null = null;
let currentE2EElectronAppPid: number | null = null;
let prelaunchedElectronOwner: PrelaunchedElectronOwner | undefined;
async function disposeOwnedElectron() {
  const current = prelaunchedElectronOwner;
  prelaunchedElectronOwner = undefined;
  await current?.dispose();
}
let currentE2EWorkerSpecs: string[] = [];
let currentE2EBeforeSessionError: unknown = null;
let e2eFailureArtifacts: E2EFailureArtifactCollector | null = null;
let currentE2EWorkerSessionSpecs: string[] = [];
let currentE2EChromiumUserDataDir: string | null = null;
const e2eWorkerLifecycleStarts = new Map<string, { specs: string[]; startedAt: Date }>();

applyE2EProviderEnv();

async function measureE2ELifecyclePhase<T>(
  phase: E2ELifecyclePhase,
  context: { cid?: string; specs?: string[] },
  run: () => Promise<T> | T,
): Promise<T> {
  return await runMeasuredE2ELifecyclePhase(phase, context, e2eReporter.recordLifecycleEvent, run);
}

async function runE2EDiagnosticWithTimeout<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(), timeoutPromise]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function loadE2ELocalEnv() {
  for (const envFile of E2E_LOCAL_ENV_FILES) {
    if (!existsSync(envFile)) {
      continue;
    }

    const parsedEnv: Record<string, string> = {};
    const result = loadDotenv({
      path: envFile,
      processEnv: parsedEnv,
      quiet: true,
    });
    if (result.error) {
      throw new Error(`Failed to load e2e env file: ${envFile}`, {
        cause: result.error,
      });
    }
    for (const [key, value] of Object.entries(parsedEnv)) {
      if (!process.env[key]?.trim()) {
        process.env[key] = value;
      }
    }
  }
}

function readRequestedE2ESpecs() {
  const specs = new Set<string>();
  appendRequestedE2ESpecs(specs, process.env.SPARK_E2E_SPEC);

  for (let index = 0; index < process.argv.length; index += 1) {
    const arg = process.argv[index];
    if (!arg) {
      continue;
    }
    if (arg === "--spec") {
      appendRequestedE2ESpecs(specs, process.argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg.startsWith("--spec=")) {
      appendRequestedE2ESpecs(specs, arg.slice("--spec=".length));
    }
  }

  return [...specs];
}

function readRequestedE2EExcludeSpecs() {
  const specs = new Set<string>();
  appendRequestedE2ESpecs(specs, process.env.SPARK_E2E_EXCLUDE_SPEC);

  for (let index = 0; index < process.argv.length; index += 1) {
    const arg = process.argv[index];
    if (!arg) {
      continue;
    }
    if (arg === "--exclude") {
      appendRequestedE2ESpecs(specs, process.argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg.startsWith("--exclude=")) {
      appendRequestedE2ESpecs(specs, arg.slice("--exclude=".length));
    }
  }

  return [...specs];
}

function appendRequestedE2ESpecs(specs: Set<string>, value?: string) {
  if (!value?.trim()) {
    return;
  }

  // Fix reason: under `pnpm test:e2e -- --spec <file>` WDIO still loads the config first;
  // if the config only reads SPARK_E2E_SPEC, it would actually fall back to all specs, and multiple workers taking turns resetting
  // .e2e-home would wipe out the upstream flash selection.
  for (const spec of value.split(",")) {
    const trimmed = spec.trim();
    if (trimmed) {
      specs.add(trimmed);
    }
  }
}

function readConfiguredUpstreamReplayFixturePaths() {
  const configured = process.env.E2E_PROVIDER_REPLAY_FIXTURE_PATH?.trim();
  if (!configured) {
    return null;
  }

  return configured
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => resolve(REPO_ROOT, item));
}

async function resolveUpstreamReplayFixturePaths(specs: string[] = []) {
  const configured = readConfiguredUpstreamReplayFixturePaths();
  const mode = readUpstreamReplayFixtureMode();
  return resolveUpstreamReplayFixturePathsFromContract({
    caseFixtureDir: UPSTREAM_CONVERSATION_SESSION_REPLAY_FIXTURE_DIR,
    caseManifestDir: UPSTREAM_CONVERSATION_SESSION_CASE_MANIFEST_DIR,
    commonFixturePath: UPSTREAM_COMMON_REPLAY_FIXTURE_PATH,
    configuredFixturePaths: configured,
    legacyFixturePaths: LEGACY_UPSTREAM_REPLAY_FIXTURE_PATHS,
    mode,
    pluginFixturePaths:
      configured || mode === "strict-case-local"
        ? []
        : await resolvePluginReplayFixturePaths({
            fixtureRoot: UPSTREAM_REPLAY_FIXTURE_ROOT,
            specs,
          }),
    specs,
  });
}

function readUpstreamReplayFixtureMode(): UpstreamReplayFixtureMode {
  const mode = process.env.E2E_PROVIDER_REPLAY_FIXTURE_MODE?.trim() || "compatible";
  if (mode === "compatible" || mode === "strict-case-local") {
    return mode;
  }
  throw new Error(
    `Unsupported E2E_PROVIDER_REPLAY_FIXTURE_MODE=${mode}. Expected compatible or strict-case-local.`,
  );
}

function readPositiveIntegerEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`);
  }
  return Math.floor(parsed);
}

function readUpstreamBaseUrlPart(part: "host" | "protocol") {
  if (!E2E_PROVIDER_UPSTREAM_BASE_URL) return "";
  const url = new URL(E2E_PROVIDER_UPSTREAM_BASE_URL);
  return part === "host" ? url.host : url.protocol.replace(/:$/u, "");
}

function readE2EProviderPresetName(): E2EProviderPresetName {
  const configured =
    process.env.E2E_PROVIDER_PRESET?.trim() || process.env.LLM_E2E_PROVIDER_PRESET?.trim();
  if (!configured) {
    // By default use the upstream provider configured by environment variables (E2E_PROVIDER_BASE_URL / API_KEY / MODEL);
    // Fix reason: after the rebase the default once landed on GLM highspeed, which requests open.bigmodel.cn and makes the manual acceptance chain inconsistent.
    return "env";
  }
  if (
    configured === "env" ||
    configured === "glmhighspeed" ||
    configured === "bigmodel53" ||
    configured === "stagingmodel"
  ) {
    return configured;
  }
  throw new Error(
    `Unsupported E2E_PROVIDER_PRESET=${configured}. ` +
      "Expected env, glmhighspeed, bigmodel53, or stagingmodel.",
  );
}

function resolveActiveE2EProviderEnv(specs: string[] = configuredE2ESpecs) {
  return {
    providerId: e2eProviderPreset.providerId,
    providerName: e2eProviderPreset.providerName,
    model: e2eProviderPreset.model,
    thoughtLevel: readE2EThoughtLevel(),
  };
}

function applyE2EProviderEnv(specs: string[] = configuredE2ESpecs) {
  const providerEnv = resolveActiveE2EProviderEnv(specs);
  process.env.E2E_PROVIDER_PRESET = e2eProviderPresetName;
  process.env.E2E_PROVIDER_ID = providerEnv.providerId;
  process.env.E2E_PROVIDER_NAME = providerEnv.providerName;
  process.env.E2E_PROVIDER_MODEL = providerEnv.model;
  process.env.E2E_PROVIDER_ALTERNATE_PROVIDER_ID = E2E_PROVIDER_ALTERNATE_PROVIDER_ID;
  process.env.E2E_PROVIDER_ALTERNATE_PROVIDER_NAME = E2E_PROVIDER_ALTERNATE_PROVIDER_NAME;
  process.env.E2E_PROVIDER_ALTERNATE_MODEL = E2E_PROVIDER_SECONDARY_MODEL;
  process.env.E2E_PROVIDER_THOUGHT_LEVEL = providerEnv.thoughtLevel;
  // Fix reason: runnerEnv is only guaranteed visible to the WDIO spec process; the Electron/Host startup chain inherits
  // the wdio config process environment. The request-safety capture and the production control plane chosen by live-team, if written only to runnerEnv,
  // would let the Agent keep accessing the test domain; live-team's production JWT would then trigger 401.
  Object.assign(
    process.env,
    getE2EProviderEndpointEnv(specs, e2eProviderPresetName, upstreamE2EHttpMode),
  );
}

function readE2EThoughtLevel() {
  for (const envName of ["E2E_PROVIDER_THOUGHT_LEVEL", "LLM_E2E_THOUGHT_LEVEL"]) {
    if (process.env[envName] !== undefined) {
      return process.env[envName]?.trim() ?? "";
    }
  }
  return e2eProviderPreset.thoughtLevel;
}

function readUpstreamE2EHttpMode() {
  const mode = resolveUpstreamE2EHttpMode({
    explicitReplayFixture: Boolean(process.env.E2E_PROVIDER_REPLAY_FIXTURE_PATH?.trim()),
    manualReview: manualReviewE2E,
    requestedMode: requestedUpstreamE2EHttpMode,
  });
  process.env.E2E_PROVIDER_HTTP_MODE = mode;
  return mode;
}

function applyUpstreamE2EHttpModeForWorker(specs: string[]) {
  upstreamE2EHttpMode = resolveUpstreamE2EHttpModeForWorker({
    caseLocalReplayFixtureAvailable: hasUpstreamCaseLocalReplayFixtureForWorker({
      caseFixtureDir: UPSTREAM_CONVERSATION_SESSION_REPLAY_FIXTURE_DIR,
      specs,
    }),
    explicitReplayFixture: Boolean(process.env.E2E_PROVIDER_REPLAY_FIXTURE_PATH?.trim()),
    requestedMode: requestedUpstreamE2EHttpMode,
    specs,
  });
  // Bug root cause: the combined run's global manual-review switch used to pin formal workers to
  // capture too, so case-local replay connected directly to the real model and produced false failures. The mode must be re-decided before each
  // Electron launch from that worker's spec and fixture completeness.
  process.env.E2E_PROVIDER_HTTP_MODE = upstreamE2EHttpMode;
}

function applyAskUserQuestionClockScaleForWorker(specs: string[]) {
  const scale = resolveAskUserQuestionClockScaleForWorker({
    requestedScale: requestedAskUserQuestionClockScale,
    specs,
  });
  if (scale) {
    // Bug root cause: this pending case's five-minute deadline depends on test-clock scaling; when run alone it is
    // injected manually, and full-run workers that do not inherit it fail right before product startup. Inject per spec and
    // clean up at the next worker, preventing the scaling from leaking into ordinary AskUserQuestion behavior.
    process.env[ASK_USER_QUESTION_E2E_CLOCK_SCALE_ENV] = scale;
  } else {
    delete process.env[ASK_USER_QUESTION_E2E_CLOCK_SCALE_ENV];
  }
}

function prepareDesktopAppBuild() {
  if (E2E_PACKAGED_APP_BINARY_PATH) {
    if (!existsSync(E2E_PACKAGED_APP_BINARY_PATH)) {
      throw new Error(`[e2e] packaged app binary missing: ${E2E_PACKAGED_APP_BINARY_PATH}`);
    }
    console.log(`[e2e] using packaged app: ${E2E_PACKAGED_APP_BINARY_PATH}`);
    return;
  }
  // Bug root cause: on Windows the Agent CLI can only start through zcode-runtime-host.exe, while the build:no-runtime-assets
  // below does not produce it, so every Windows CI case reports runtime host missing /
  // empty slash directory. A reused build (SPARK_E2E_SKIP_BUILD) must also be checked, since the artifact is not protected by the out stamp.
  ensureWindowsRuntimeHost();
  // Bug cause: the lightweight build does not produce the preinstalled entry shim, and Windows only fails at the install-to-run check.
  // Prepare before the reuse decision, avoiding entering cases when an old out exists but the local native resources are missing.
  ensureWindowsPreinstalledEntryShim();
  // Fix reason: the WDIO config is parsed by esbuild first; strings executable on CI must keep ASCII quotes.
  // The shard's mock port is allocated only after the parent build; when a web mock exists, the compile-time origin must be rebuilt for the current port.
  if (shouldReuseDesktopE2EBuild(process.env)) {
    console.log("[e2e] SPARK_E2E_SKIP_BUILD=1, skipping onPrepare build");
    assertDesktopE2EBuildReady("SPARK_E2E_SKIP_BUILD=1");
    return;
  }
  // Bugfix: running `wdio run` directly bypasses package.json's pretest:e2e; only checking
  // whether the out files exist would run an old renderer, showing up as "fixed but e2e still white screen / no action".
  // So the WDIO entry always builds first, ensuring tests use the desktop artifacts matching the current source.
  runPnpmWorkspaceCommand(["--filter", "@spark/desktop", "build:no-runtime-assets"]);
  assertDesktopE2EBuildReady("onPrepare build");
}

// On non-Windows the script's --if-windows skips it; --ensure reuses existing artifacts by source digest and only calls CMake when missing or stale.
// The caller holds the E2E build lock, so shard runners do not write the same bundled-tools directory concurrently.
function ensureWindowsRuntimeHost() {
  execFileSync(
    process.execPath,
    [resolve(REPO_ROOT, "scripts/build-windows-runtime-host.mjs"), "--if-windows", "--ensure"],
    { cwd: REPO_ROOT, env: createPnpmChildEnv(), stdio: "inherit" },
  );
}

function ensureWindowsPreinstalledEntryShim() {
  if (process.platform !== "win32") return;
  const targetArch = (process.env.SPARK_TARGET_ARCH ?? process.arch).toLowerCase();
  // The shard parent process has already prepared the cache; the child only validates and gets its own copy, and must not compile the shared artifacts again.
  const mode = shouldReuseDesktopE2EBuild(process.env) ? "--check" : "--ensure";
  execFileSync(
    process.execPath,
    [
      resolve(REPO_ROOT, "packages/desktop/scripts/build-windows-preinstalled-entry-shim.mjs"),
      mode,
      "--stage-dir",
      resolve(E2E_RUN_CACHE_DIR, "bundled-tools", `win32-${targetArch}`, "preinstalled-entry-shim"),
    ],
    {
      cwd: REPO_ROOT,
      env: createPnpmChildEnv(),
      stdio: "inherit",
      timeout: PREINSTALLED_ENTRY_SHIM_PROCESS_TIMEOUT_MS,
      killSignal: "SIGKILL",
    },
  );
}

function runPnpmWorkspaceCommand(
  args: string[],
  options?: { timeoutMs?: number; env?: Record<string, string> },
) {
  execFileSync(PNPM_COMMAND, args, {
    cwd: REPO_ROOT,
    env: { ...createPnpmChildEnv(), ...options?.env },
    stdio: "inherit",
    // Bug root cause: prepare:remote-assets downloads node binaries on CI and builds several packages serially;
    // with no timeout, once a download/build hangs, wdio onPrepare holds the dedicated runner until the job's
    // global timeout. Only a generous anti-hang cap is given here (a cold-cache full prepare takes about 10 minutes), not for rate limiting;
    // the other call sites (local builds) stay without a timeout.
    ...(options?.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
    // Fix reason: on a Windows runner `pnpm` is provided by a cmd shim, and calling execFileSync("pnpm.cmd") directly
    // reports spawnSync EINVAL in some CI environments, making WDIO keep launching Electron with missing/old artifacts.
    shell: process.platform === "win32",
  });
}

function assertDesktopE2EBuildReady(context: string) {
  if (!existsSync(DESKTOP_BUILD_ENTRY_POINT)) {
    throw new Error(
      `[e2e] ${context}: desktop main entrypoint missing: ${DESKTOP_BUILD_ENTRY_POINT}`,
    );
  }

  if (!isRendererE2EStoreBridgeCompiled(E2E_RENDERER_ASSETS_DIR)) {
    throw new Error(`[e2e] ${context}: renderer build is missing VITE_ZCODE_E2E_STORE_BRIDGE=1`);
  }
}

async function stageDesktopE2EAppOutput() {
  await rm(E2E_APP_OUTPUT_DIR, { force: true, recursive: true });
  // Fix reason: dev-mode pre-dev/tsup watch rebuilds the shared packages/desktop/out; if a long batch launches
  // straight from out, after the directory is emptied mid-run later loadFile calls land on chrome-error://. After the build completes,
  // copy immutable app artifacts per runId, isolating E2E completely from parallel dev processes.
  // Use copy-on-write to cut the preparation cost of multiple shards; hard links sharing an inode cannot be used, otherwise a type check
  // overwriting out/host in place would also corrupt the isolated copies already started.
  if (E2E_SHARED_STAGE && process.platform === "win32") {
    // Windows has no copy-on-write, and copying the whole out takes 11s; the renderer (6650 files, 141MB) is read-only at runtime,
    // so one copy is shared by signature, while small directories like main are copied as usual (cases write startup files into main).
    const staged = await stageE2EAppOutputWithSharedRenderer({
      sourceDir: DESKTOP_BUILD_OUTPUT_DIR,
      destinationDir: E2E_APP_OUTPUT_DIR,
      cacheRoot: resolve(E2E_SHARED_STAGE_DIR, "renderer"),
    });
    console.log(`[e2e] renderer ${staged.reused ? "复用" : "新建"}共享快照 ${staged.renderer}`);
  } else {
    await stageE2EAppOutput(DESKTOP_BUILD_OUTPUT_DIR, E2E_APP_OUTPUT_DIR);
  }
  if (!existsSync(E2E_APP_ENTRY_POINT)) {
    throw new Error(`[e2e] staged desktop main entrypoint missing: ${E2E_APP_ENTRY_POINT}`);
  }
  if (!isRendererE2EStoreBridgeCompiled(E2E_APP_RENDERER_ASSETS_DIR)) {
    throw new Error("[e2e] staged renderer is missing VITE_ZCODE_E2E_STORE_BRIDGE=1");
  }
}

/**
 * Prepare and stage the SSH remote release for the specs scheduled this round; skip when not needed, and record no timing phase.
 * Spec: see docs/testing/conversation-session-automatic-e2e-ci.md, section "SSH remote assets 自动准备" (automatic preparation of SSH remote assets).
 */
async function prepareSshRemoteReleaseForRun(
  specs: string[],
  agentBundleBuiltThisRun: boolean,
): Promise<void> {
  if (
    !hasRequiredSshE2EEnvironment(process.env) &&
    !process.env.SPARK_E2E_SSH_HOST?.trim() &&
    !process.env.SPARK_E2E_SSH_A_HOST?.trim() &&
    !process.env.SPARK_E2E_SSH_B_HOST?.trim()
  ) {
    return;
  }
  // Bug root cause: it used to prepare whenever the runner had SSH environment variables configured. CI's SSH credentials are project-level variables,
  // so an MR changing only ordinary specs (2026-11-17 job 1143279, none of 6 specs use SSH) would also, due to a mismatched commit receipt,
  // rebuild the remote packages for all platforms and build the agent one extra round. Changed to look only at the import relationships of this round's scheduled specs;
  // cases the decision misses fail at the fallback of ssh-remote-p0's config entry.
  const requiredSpecs = await listSpecsRequiringRemoteRelease({
    desktopDir: DESKTOP_DIR,
    specFiles: resolveE2EScheduledSpecFiles({
      baseDir: DESKTOP_DIR,
      exclude: config.exclude ?? [],
      specs,
    }),
  });
  if (requiredSpecs.length === 0) {
    console.log("[e2e] no scheduled spec needs the SSH remote release; skipping remote assets");
    return;
  }
  console.log(
    `[e2e] ${requiredSpecs.length} scheduled spec(s) need the SSH remote release, e.g. ${requiredSpecs[0]}`,
  );
  // The same lock as the desktop build: mock-cdn/releases/<version> is a shared workspace directory, and parallel runners must not rebuild it at the same time.
  await measureE2ELifecyclePhase("prepare:remote-release", { specs: requiredSpecs }, () =>
    withE2EDesktopBuildLock({}, async () => {
      // Bug root cause: on CI only the build:remote:assets job produces mock-cdn/releases/<version>, and it runs on a generic
      // macos runner slot; conversation e2e is on a dedicated runner, and the persistent mock-cdn workspace directories are not
      // shared, so after a version bump the dedicated runner is bound to lack the new release, and a direct fatal would turn every upgrade into a
      // CI-only failure. Changed to auto-run prepare:remote-assets (idempotent) when the directory is missing, and only if it is still missing after production is
      // fail-closed。
      // Bug root cause: packages/desktop's prepare:remote-assets was deleted along with the legacy asset pipeline,
      // and `pnpm --filter @spark/desktop prepare:remote-assets` fails with ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT
      // and makes every SSH E2E fatal at the onPrepare stage; the root package.json's
      // prepare:remote-assets（→ @spark/server-cli stage:remote-assets）。runPnpmWorkspaceCommand
      // cwd is fixed to REPO_ROOT, so passing the script name directly hits the root script.
      // When the local Docker runner declares "Linux only", the helper reads the descriptor to judge the two Linux targets,
      // and only calls `SPARK_ENV=test pnpm prepare:remote-assets:linux`; behavior is unchanged when undeclared.
      await ensureSshRemoteReleaseAssets({
        releaseDir: E2E_REMOTE_RELEASE_SOURCE_DIR,
        buildRevision: process.env.CI_COMMIT_SHA,
        scope: resolveSshRemoteReleaseScope(process.env),
        // Bug root cause: the first target of stage:remote-assets runs build-desktop-agent-cli.mjs once more,
        // with exactly the same build script and environment as prepareSparkAgentServer's, so one run builds the agent twice.
        // Let the packager reuse only when this round's onPrepare really built the agent (review CR-01 round 2):
        // SPARK_E2E_SKIP_AGENT_BUILD=1 only checks the entry exists, and the bundle may come from an old build, so the packager must rebuild it.
        agentBundleBuiltThisRun,
        prepareReleaseAssets: (request) =>
          runPnpmWorkspaceCommand([request.script, ...request.args], {
            // Anti-hang cap: a cold-cache full prepare takes about 10 minutes; 30 minutes only takes effect in a "completely stuck" case, to
            // make onPrepare fail and exit, leaving the normal slow path unaffected.
            timeoutMs: 30 * 60 * 1000,
            env: request.env,
          }),
      });
      // Bug root cause: the dual-SSH case only configures A/B targets; if only the common host were recognized here, the
      // remote release built from the current source would not go into the runId-isolated directory, and the remote would keep reusing the same-version old
      // server bundle, rejecting new fields like enabledSource with the old protocol schema.
      await stageE2EAppOutput(E2E_REMOTE_RELEASE_SOURCE_DIR, E2E_REMOTE_RELEASE_OUTPUT_DIR);
    }),
  );
  // The worker's fallback check only trusts the directory onPrepare hands down: runnerEnv is the only reliable channel to workers.
  if (!config.runnerEnv) {
    throw new Error("wdio config 缺少 runnerEnv，remote release 目录无法透传给 worker");
  }
  Object.assign(config.runnerEnv, { [REMOTE_RELEASE_DIR_ENV]: E2E_REMOTE_RELEASE_OUTPUT_DIR });
}

function isRendererE2EStoreBridgeCompiled(rendererAssetsDir: string) {
  if (!existsSync(rendererAssetsDir)) {
    return false;
  }

  return readdirSync(rendererAssetsDir, { withFileTypes: true }).some((entry) => {
    if (!entry.isFile() || !entry.name.endsWith(".js")) {
      return false;
    }

    const source = readFileSync(resolve(rendererAssetsDir, entry.name), "utf-8");
    return /["'\x60]?VITE_ZCODE_E2E_STORE_BRIDGE["'\x60]?\s*:\s*["'\x60]1["'\x60]/u.test(source);
  });
}

function createPnpmChildEnv() {
  // Bugfix: to load the TypeScript config, WDIO injects the tsx loader via NODE_OPTIONS.
  // After pnpm 11 inherits that loader, it mistakenly tries to load a .pnpmfile.mjs that does not exist at the repo root,
  // making the onPrepare build error out; the child pnpm only executes workspace scripts and does not need to inherit it.
  const { NODE_OPTIONS: _nodeOptions, ...env } = process.env;
  return {
    ...env,
    // Bugfix: WDIO moves HOME/USERPROFILE to .e2e-home to isolate app data;
    // but onPrepare's child pnpm needs the corepack/nvm cache in the real user directory, otherwise
    // after CI cleans .e2e-home it cannot find the corepack-managed pnpm.mjs.
    ...(HOST_HOME_DIR ? { HOME: HOST_HOME_DIR } : {}),
    ...(HOST_USERPROFILE_DIR ? { USERPROFILE: HOST_USERPROFILE_DIR } : {}),
    // Bugfix: the agent build script enters the apps/spark-cli sub-workspace; pnpm 11's
    // verify-deps-before-run triggers a sub-workspace install, but at runtime that workspace
    // depends on the root repo's @spark/shared, so the auto install cannot resolve, and it must be turned off in the E2E build chain.
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
    // Fix reason: E2E depends on the renderer exposing the store bridge; inject it explicitly only in the WDIO build chain,
    // avoiding ordinary production/test product builds accidentally exposing a mutable global store.
    VITE_ZCODE_E2E_STORE_BRIDGE: "1",
    SPARK_DESKTOP_AGENT_BUILD_MODE: env.SPARK_DESKTOP_AGENT_BUILD_MODE ?? "pnpm",
  };
}

/** Returns whether the agent bundle was really built this round; the branch that only checks the entry exists returns false (see prepareSshRemoteReleaseForRun). */
function prepareSparkAgentServer(): boolean {
  if (E2E_PACKAGED_APP_BINARY_PATH) {
    // A real Preview package must use the bundled Agent; the test runner is forbidden to inject a source entry that would mask a missing-package defect.
    configureSparkAgentServerEnv();
    return false;
  }
  if (process.env.SPARK_E2E_SKIP_AGENT_BUILD === "1") {
    // Fix reason: in Windows full E2E sharding the parent runner builds the agent once for everyone; if a child WDIO built it again,
    // it would concurrently overwrite the same dist directory. Even when skipping, the entry is still validated, so old or missing artifacts do not start silently.
    console.log("[e2e] SPARK_E2E_SKIP_AGENT_BUILD=1, skipping agent build");
    if (!existsSync(SPARK_CLI_ENTRYPOINT)) {
      throw new Error(`ZCode CLI entrypoint not found: ${SPARK_CLI_ENTRYPOINT}`);
    }
    configureSparkAgentServerEnv();
    return false;
  }

  // Bugfix: e2e was still looking for the old native zcode-agent binary outside the repo, and calling the deleted
  // `build:agent-exe`. The desktop now uniformly exposes the Spark Protocol through zcode-cli's app-server JS bundle,
  // so this reuses the build script of the official dev entry, after which the bundled resolver
  // selects the validated bundle, keeping storage-preparation capability and the official desktop startup contract.
  execFileSync(process.execPath, [BUILD_DESKTOP_AGENT_SCRIPT], {
    cwd: REPO_ROOT,
    env: createPnpmChildEnv(),
    stdio: "inherit",
  });

  if (!existsSync(SPARK_CLI_ENTRYPOINT)) {
    throw new Error(`ZCode CLI entrypoint not found: ${SPARK_CLI_ENTRYPOINT}`);
  }

  configureSparkAgentServerEnv();
  return true;
}

function configureSparkAgentServerEnv() {
  // Database preparation only trusts the entry confirmed by the bundled resolver. Even if E2E fills this round's bundle into a custom
  // command, it is rejected as unsupported_runtime; clear the inherited override and reuse the official desktop resolution chain.
  delete process.env.SPARK_AGENT_SERVER_COMMAND;
  delete process.env.SPARK_AGENT_SERVER_ARGS_JSON;
  delete process.env.SPARK_AGENT_SERVER_CWD;
}

function assertUpstreamCaptureConfig() {
  if (!e2eProviderPreset.baseUrl) {
    throw new Error(
      `E2E_PROVIDER_HTTP_MODE=capture with ${e2eProviderPresetName} requires E2E_PROVIDER_BASE_URL.`,
    );
  }
  const apiKey = readE2EProviderApiKey();
  if (apiKey && apiKey !== "xxx") {
    return;
  }

  // Fix reason: default e2e has switched to fixture replay; only an explicit capture reaches the real
  // upstream. When capturing fixtures, the real key must be validated in advance, avoiding baking failure responses into the repo.
  throw new Error(
    `E2E_PROVIDER_HTTP_MODE=capture with ${e2eProviderPresetName} requires one of: ${e2eProviderPreset.apiKeyEnvNames.join(", ")}.`,
  );
}

function readE2EProviderApiKey() {
  for (const envName of e2eProviderPreset.apiKeyEnvNames) {
    const value = process.env[envName]?.trim();
    if (value) {
      return value;
    }
  }
  return "";
}

function ensureUpstreamReplayConfig() {
  process.env.E2E_PROVIDER_API_KEY = E2E_PROVIDER_REPLAY_API_KEY;
}

async function startUpstreamE2EHttp(specs: string[] = []) {
  await stopUpstreamE2EHttp();
  if (
    upstreamE2EHttpMode === "capture" ||
    specs.some((spec) => spec.includes("conversation-session-toolsearch"))
  ) {
    applyE2EWorkerReplayProxyEnv(process.env, [], "", configuredE2EWorkerNetworkEnv);
    await startUpstreamCaptureProxy(specs);
    return;
  }

  ensureUpstreamReplayConfig();
  upstreamReplayServer = await startUpstreamReplayServer({
    artifactPath: UPSTREAM_CAPTURE_ARTIFACT_PATH,
    fixtureVariables: createE2EReplayFixtureVariables(E2E_HOME_DIR),
    fixturePaths: await resolveUpstreamReplayFixturePaths(specs),
  });
  upstreamE2EBaseUrl = upstreamReplayServer.baseUrl;
  process.env.E2E_PROVIDER_CAPTURE_MODE = "replay";
  process.env.E2E_PROVIDER_CAPTURE_PATH = upstreamReplayServer.artifactPath;
  process.env.E2E_PROVIDER_CAPTURE_PROXY_URL = upstreamReplayServer.baseUrl;
  process.env.E2E_PROVIDER_EXPECTED_HOST = `${upstreamReplayServer.host}:${upstreamReplayServer.port}`;
  process.env.E2E_PROVIDER_EXPECTED_PROTOCOL = "http";
  process.env.E2E_PROVIDER_RUNTIME_BASE_URL = upstreamReplayServer.baseUrl;
  process.env.NO_PROXY = DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY;
  process.env.no_proxy = DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY;
  applyE2EWorkerReplayProxyEnv(
    process.env,
    specs,
    upstreamReplayServer.baseUrl,
    configuredE2EWorkerNetworkEnv,
  );
  writeUpstreamE2ERuntimeFile("replay", upstreamReplayServer.baseUrl);
}

function shouldUseCodingPlanTeamMock(specs: string[] = []) {
  return shouldPrepareCodingPlanTeamMock(specs);
}

async function startCodingPlanTeamMockIfNeeded(specs: string[] = []) {
  if (!shouldUseCodingPlanTeamMock(specs)) {
    await stopCodingPlanTeamMock();
    return;
  }

  const preparedBaseUrl = process.env[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV]?.trim();
  if (!codingPlanTeamMockServer && preparedBaseUrl) {
    // Bugfix: probe liveness before adopting. If the launcher inherited a stale dead URL from the shell, or the worker's
    // runnerEnv points at a launcher server that has exited, silently adopting it would cut off the control plane and data plane at once.
    if (await isCodingPlanTeamMockAlive(preparedBaseUrl)) {
      codingPlanTeamMockBaseUrl = preparedBaseUrl;
      applyCodingPlanTeamMockEnv(process.env, preparedBaseUrl);
      applyZaiBusinessTeamMockEnv(process.env, preparedBaseUrl, specs);
      return;
    }
    delete process.env[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV];
  }
  if (codingPlanTeamMockServer) {
    applyCodingPlanTeamMockEnv(process.env, codingPlanTeamMockBaseUrl);
    applyZaiBusinessTeamMockEnv(process.env, codingPlanTeamMockBaseUrl, specs);
    return;
  }
  if (process.env.WDIO_WORKER_ID !== undefined) {
    // Fail fast: a server newly started inside a worker is reachable only by test code; Electron/Host still point to
    // the address the launcher allocated in onPrepare (see the onPrepare comment). Getting here means runnerEnv
    // carries no live mock address; a silent downgrade would only make waitForMockRequest timeouts harder to debug.
    throw new Error(
      "coding plan reset mock 未在 onPrepare 准备（runnerEnv 缺少存活的 SPARK_E2E_CODING_PLAN_MOCK_URL）",
    );
  }

  let caseMode:
    | "default"
    | typeof SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE
    | "model-provider-plan-surface" = "default";
  let subagentOAuthTokenIssued = false;
  let modelProviderCatalogMode: "full" | "partial" | "unavailable" = "full";
  // Project Token offline recovery (PTN): a short-lived PAT forces model requests to re-issue; when offline, the connection is cut directly,
  // and Host fetch gets a transport failure with no HTTP response (project_token_network_error), the same class as a real network loss.
  let projectTokenLifetimeSeconds = 600;
  let projectTokenNetworkDown = false;
  let projectTokenIssueAttempts = 0;
  let projectTokenDroppedAttempts = 0;
  let projectTokenLatestExpiresAtMs = 0;
  // Public config appended by cases via /__e2e/coding-plan/client-configs (such as draft model migration rules);
  // cleared on case-mode reset, never lingering across cases.
  let extraClientConfigs: Record<string, unknown> = {};
  let presentation: EntitlementPresentation | undefined;
  let scenario: "personalOnly" | "teamOnly" | "both" = "both";
  // The specs the launcher receives may be globs; the expanded files must be examined.
  // Bugfix (mac conversation job, 2026-11-16): SPARK_E2E_SPEC is often a directory glob, so judging by file name is always false.
  // The gateway can only be held by the launcher (it cannot outlive worker exit), so whether to start it is decided from the whole expanded batch of files;
  // whether to hand the current worker the Team off-peak rollout is set separately per worker by case-mode (offPeakTeamConfig).
  if (
    isOffPeakTeamPlanSpec(
      resolveE2EScheduledSpecFiles({ baseDir: DESKTOP_DIR, exclude: [], specs: [...specs] }),
    )
  ) {
    // The generic product mock would be replaced with a personal fake credential, which cannot verify Team. Only replace the HTTP server in the test process.
    const { startOffPeakMockGateway, createServiceLogger } = await import("@spark/services/node");
    offPeakTeamGateway = await startOffPeakMockGateway(
      {
        logger: createServiceLogger("e2e-offpeak-team", { isDebugEnabled: false }),
        resolveUpstream: async () => {
          throw new Error("Team E2E 不允许访问真实上游");
        },
      },
      {
        port: 0,
        readyDelayMs: 0,
        readyTtlMs: 600000,
        activeMs: 600000,
        scenario: "foreground-subagents",
      },
    );
    process.env.SPARK_OFFPEAK_MOCK_PORT = String(offPeakTeamGateway.port);
  }
  // The standalone Start Plan case needs billing/balance to return Start Plan entitlements and models from first launch;
  // each worker sets it via case-mode before Electron starts, see configureCodingPlanTeamMockForSpecs.
  let providerResponsive = false;
  // Bugfix (review CR-01): the rollout used to take the launcher's whole-batch decision, so non-Team cases in the same batch also received
  // offPeak.enable_offpeak_task=true, making solo and batch runs differ. Changed to reset per worker via case-mode.
  let offPeakTeamConfig = false;
  let faultMode:
    | "none"
    | "optionalActivity"
    | "quotaBusinessFailure"
    | "quotaFailure"
    | "startBalance"
    | "startBalanceFailure"
    | "unavailableTeam"
    | "expiredTeam"
    | "twoTeams" = "none";
  let resetScenario:
    | "none"
    | "emptyThenGrant"
    | "existingMultiple"
    | "fiveHourUse"
    | "multiFiveHourUse"
    | "multiFiveHourUseLagging"
    | "urgentOpportunity"
    | "weekToggle" = "none";
  let resetScenarioStartedAt = Date.now();
  let resetOpportunityGranted = false;
  let resetUseAccepted = false;
  let resetUseConfirmed = false;
  // Bugfix: used_at must be latched at the confirmation moment. If every /status returned a fresh Date.now(),
  // the client would treat each poll as a new completion, repeating history/read, force-refreshing entitlements, and even replaying animations.
  let resetUsedAt: number | null = null;
  // multiFiveHourUse (QR-E2E-14): FIVE_HOUR holds 2 chances, and /use consumes the earliest one immediately (no confirm
  // step). Count idempotently by idempotency_key, consistent with the real server: a client resending an old key does not consume another.
  const resetMultiUsedKeys = new Set<string>();
  let resetMultiUnread = false;
  // multiFiveHourUseLagging (QR-E2E-15): on top of multiFiveHourUse, the /use consumption result becomes visible in /status only after a delay of
  // RESET_USE_VISIBLE_LAG_MS; within the window /status returns the pre-consumption snapshot (the previous used_at).
  const RESET_USE_VISIBLE_LAG_MS = 600;
  // weekToggle (QR-E2E-16): FIVE_HOUR and WEEK have 1 each; whether WEEK is visible in /status is toggled by the test via
  // /__e2e/coding-plan/reset-week-available, simulating a weekly chance consumed elsewhere and then issued again.
  let resetWeekAvailable = true;
  let resetMultiLag: {
    usedAt: number | null;
    usedCount: number;
    unread: boolean;
    visibleAt: number;
  } | null = null;
  const requests: Array<{
    body?: unknown;
    headers: Record<string, string | string[] | undefined>;
    method: string;
    path: string;
    query: Record<string, string>;
  }> = [];
  const shareMockRoute = await createConversationShareMockRoute();
  codingPlanTeamMockServer = createServer(async (request, response) => {
    if (await shareMockRoute(request, response)) return;
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (offPeakTeamGateway && url.pathname.startsWith("/api/v1/off-peak/")) {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const headers = Object.fromEntries(
        Object.entries(request.headers).flatMap(([key, value]) =>
          typeof value === "string" && !["host", "connection", "content-length"].includes(key)
            ? [[key, value]]
            : [],
        ),
      );
      const upstream = await fetch(new URL(request.url!, offPeakTeamGateway.origin), {
        method: request.method,
        headers,
        ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
      });
      response.writeHead(upstream.status, Object.fromEntries(upstream.headers));
      response.end(Buffer.from(await upstream.arrayBuffer()));
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/case-mode" && request.method === "POST") {
      presentation = undefined;
      const body = await readRequestJson<{
        mode?: typeof caseMode;
        offPeakTeam?: boolean;
        providerResponsive?: boolean;
        projectTokenLifetimeSeconds?: unknown;
      }>(request);
      caseMode =
        body.mode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE
          ? SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE
          : body.mode === "model-provider-plan-surface"
            ? "model-provider-plan-surface"
            : "default";
      subagentOAuthTokenIssued = false;
      // Bugfix (mac conversation job, 2026-11-16): it was only judged in onPrepare from the launcher's specs,
      // and with globs this is always false at runtime, so the recommendation popup never appears; values changed by a case via scenario would also leak to later workers.
      providerResponsive = body.providerResponsive === true;
      offPeakTeamConfig = body.offPeakTeam === true;
      modelProviderCatalogMode = "full";
      extraClientConfigs = {};
      scenario =
        caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE ? "personalOnly" : "both";
      faultMode = "none";
      projectTokenLifetimeSeconds =
        typeof body.projectTokenLifetimeSeconds === "number" && body.projectTokenLifetimeSeconds > 0
          ? body.projectTokenLifetimeSeconds
          : 600;
      projectTokenNetworkDown = false;
      projectTokenIssueAttempts = 0;
      projectTokenDroppedAttempts = 0;
      projectTokenLatestExpiresAtMs = 0;
      resetScenario = "none";
      resetScenarioStartedAt = Date.now();
      resetOpportunityGranted = false;
      resetUseAccepted = false;
      resetUseConfirmed = false;
      resetUsedAt = null;
      resetMultiUsedKeys.clear();
      resetMultiUnread = false;
      resetMultiLag = null;
      requests.length = 0;
      writeJson(response, { mode: caseMode, ok: true });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/client-configs" && request.method === "POST") {
      const body = await readRequestJson<{ configs?: unknown }>(request);
      if (!body.configs || typeof body.configs !== "object" || Array.isArray(body.configs)) {
        writeJson(response, { code: 400, msg: "configs must be an object" }, 400);
        return;
      }
      extraClientConfigs = body.configs as Record<string, unknown>;
      writeJson(response, { ok: true });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/project-token") {
      if (request.method === "POST") {
        const body = await readRequestJson<{ lifetimeSeconds?: unknown; networkDown?: unknown }>(
          request,
        );
        if (typeof body.lifetimeSeconds === "number" && body.lifetimeSeconds > 0)
          projectTokenLifetimeSeconds = body.lifetimeSeconds;
        if (typeof body.networkDown === "boolean") projectTokenNetworkDown = body.networkDown;
      }
      writeJson(response, {
        ok: true,
        lifetimeSeconds: projectTokenLifetimeSeconds,
        networkDown: projectTokenNetworkDown,
        issueAttempts: projectTokenIssueAttempts,
        droppedAttempts: projectTokenDroppedAttempts,
        latestExpiresAtMs: projectTokenLatestExpiresAtMs,
      });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/team-health" && request.method === "GET") {
      writeJson(response, { ok: true, mock: "team" });
      return;
    }

    if (url.pathname === "/__e2e/coding-plan/catalog-mode" && request.method === "POST") {
      const body = await readRequestJson<{ mode?: string }>(request);
      if (body.mode !== "full" && body.mode !== "partial" && body.mode !== "unavailable") {
        writeJson(response, { code: 400, msg: "invalid catalog mode" }, 400);
        return;
      }
      modelProviderCatalogMode = body.mode;
      writeJson(response, { mode: modelProviderCatalogMode, ok: true });
      return;
    }

    if (url.pathname === "/__e2e/coding-plan/scenario" && request.method === "POST") {
      const body = await readRequestJson<{
        scenario?: typeof scenario;
        faultMode?: typeof faultMode;
        providerResponsive?: boolean;
        presentation?: EntitlementPresentation;
      }>(request);
      providerResponsive = body.providerResponsive === true;
      presentation = body.presentation;
      if (
        body.scenario === "personalOnly" ||
        body.scenario === "teamOnly" ||
        body.scenario === "both"
      ) {
        scenario = body.scenario;
      }
      faultMode =
        body.faultMode === "optionalActivity" ||
        body.faultMode === "quotaBusinessFailure" ||
        body.faultMode === "quotaFailure" ||
        body.faultMode === "startBalance" ||
        body.faultMode === "unavailableTeam" ||
        body.faultMode === "expiredTeam" ||
        body.faultMode === "twoTeams" ||
        body.faultMode === "startBalanceFailure"
          ? body.faultMode
          : "none";
      requests.length = 0;
      writeJson(response, { faultMode, ok: true, scenario });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/reset-scenario" && request.method === "POST") {
      const body = await readRequestJson<{
        resetScenario?: typeof resetScenario;
      }>(request);
      resetScenario =
        body.resetScenario === "emptyThenGrant" ||
        body.resetScenario === "existingMultiple" ||
        body.resetScenario === "fiveHourUse" ||
        body.resetScenario === "multiFiveHourUse" ||
        body.resetScenario === "multiFiveHourUseLagging" ||
        body.resetScenario === "urgentOpportunity" ||
        body.resetScenario === "weekToggle"
          ? body.resetScenario
          : "none";
      resetOpportunityGranted = false;
      resetScenarioStartedAt = Date.now();
      resetUseAccepted = false;
      resetUseConfirmed = false;
      resetUsedAt = null;
      resetMultiUsedKeys.clear();
      resetMultiUnread = false;
      resetMultiLag = null;
      resetWeekAvailable = true;
      requests.length = 0;
      writeJson(response, { ok: true, resetScenario });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/reset-week-available" && request.method === "POST") {
      const body = await readRequestJson<{ available?: unknown }>(request);
      resetWeekAvailable = body.available === true;
      writeJson(response, { ok: true, available: resetWeekAvailable });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/reset-confirm-use" && request.method === "POST") {
      resetUseConfirmed = true;
      resetUsedAt ??= Date.now();
      writeJson(response, { ok: true });
      return;
    }
    if (url.pathname === "/__e2e/coding-plan/requests") {
      writeJson(response, { ok: true, requests });
      return;
    }

    const isResetMutation =
      request.method === "POST" &&
      (url.pathname.endsWith("/coding-plan/reset/opportunity") ||
        url.pathname.endsWith("/coding-plan/reset/use"));
    const requestBody = isResetMutation ? await readRequestJson<unknown>(request) : undefined;
    requests.push({
      ...(requestBody === undefined ? {} : { body: requestBody }),
      headers: {
        // The dual-JWT contract of the four reset interfaces (Authorization=spark JWT / X-Bigmodel-Authorization=MaaS JWT)
        // is asserted by cases and must be recorded as well.
        authorization: request.headers.authorization,
        "bigmodel-organization": request.headers["bigmodel-organization"],
        "bigmodel-project": request.headers["bigmodel-project"],
        "x-bigmodel-authorization": request.headers["x-bigmodel-authorization"],
      },
      method: request.method ?? "GET",
      path: url.pathname,
      query: Object.fromEntries(url.searchParams.entries()),
    });

    if (
      request.method === "GET" &&
      url.pathname === "/api/v1/oauth/profile" &&
      request.headers.authorization === `Bearer ${CN_UNLINKED_E2E_ZCODE_JWT}`
    ) {
      // A new domestic account is not registered with BigModel: profile returns the main body successfully, but without a bigmodel association block.
      writeJson(response, buildCnUnlinkedProfileResponse());
      return;
    }

    if (presentation) {
      const fixture = presentationResponse(url.pathname, presentation);
      if (fixture) {
        writeJson(response, fixture);
        return;
      }
    }

    if (
      caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE &&
      request.method === "POST" &&
      url.pathname === "/api/v1/oauth/cli/init"
    ) {
      writeJson(response, {
        code: 0,
        data: {
          authorize_url: `https://bigmodel.cn/login?appId=zcode&redirect=${encodeURIComponent("https://zcode.z.ai/api/v1/oauth/cli/callback/bigmodel")}&state=${SUBAGENT_CODING_PLAN_OAUTH_STATE}`,
          expires_at: Math.floor(Date.now() / 1000) + 300,
          flow_id: SUBAGENT_CODING_PLAN_OAUTH_FLOW_ID,
          poll_interval_sec: 30,
        },
        msg: "",
      });
      return;
    }

    if (caseMode === "model-provider-plan-surface" && request.method === "GET") {
      if (url.pathname === "/api/v2/releases/latest") {
        writeJson(response, {
          config_version: "e2e-model-provider-catalog-v1",
          version: "3.8.1-e2e",
        });
        return;
      }
      if (url.pathname === "/api/v1/client/configs") {
        if (modelProviderCatalogMode === "unavailable") {
          writeJson(
            response,
            { code: 503, data: null, msg: "catalog temporarily unavailable" },
            503,
          );
          return;
        }
        // Reason: the model catalog and the team plan catalog are two separate facts; without the plan static catalog the Composer
        // would hide the subscribed team while Automation's raw Registry menu is still visible.
        const catalogPayload = {
          ...MODEL_PROVIDER_CATALOG_PAYLOAD,
          data: {
            ...MODEL_PROVIDER_CATALOG_PAYLOAD.data,
            configs: {
              ...requestSecurityClientConfig(),
              codingPlanStaticTeamProducts: {
                [BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan]: [
                  {
                    productId: "product-team-a",
                    productName: "Team",
                    tier: "PRO",
                    subscribeMode: "CONTINUOUS",
                    subscribePeriod: "MONTHLY",
                    purchaseMethodName: "Monthly",
                    priceCurrency: "CNY",
                    payAmount: 598,
                  },
                ],
              },
            },
          },
        };
        if (modelProviderCatalogMode === "partial") {
          writeJson(response, {
            ...catalogPayload,
            data: {
              ...catalogPayload.data,
              builtinModels: catalogPayload.data.builtinModels.slice(0, 1),
              builtinProviders: catalogPayload.data.builtinProviders.slice(0, 1),
            },
          });
          return;
        }
        writeJson(response, catalogPayload);
        return;
      }
    }

    if (
      caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE &&
      request.method === "GET" &&
      url.pathname === `/api/v1/oauth/cli/poll/${SUBAGENT_CODING_PLAN_OAUTH_FLOW_ID}`
    ) {
      writeJson(response, {
        code: 0,
        data: { status: "pending" },
        msg: "",
      });
      return;
    }

    if (
      caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE &&
      request.method === "POST" &&
      url.pathname === "/api/v1/oauth/token"
    ) {
      subagentOAuthTokenIssued = true;
      writeJson(response, {
        code: 0,
        data: {
          token: "e2e-subagent-login-zcode-jwt",
          bigmodel: {
            access_token: "e2e-subagent-login-bigmodel-token",
            refresh_token: "e2e-subagent-login-bigmodel-refresh-token",
          },
        },
        msg: "",
      });
      return;
    }

    if (
      caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE &&
      request.method === "GET" &&
      url.pathname === "/api/v2/releases/latest"
    ) {
      writeJson(response, {
        config_version: resolveSubagentLoginCatalogConfigVersion(subagentOAuthTokenIssued),
        version: "3.8.1-e2e",
      });
      return;
    }

    if (
      caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE &&
      request.method === "GET" &&
      url.pathname === "/api/v1/client/configs"
    ) {
      writeJson(
        response,
        resolveSubagentLoginCatalogPayload({
          configVersion: url.searchParams.get("config_version"),
          oauthTokenIssued: subagentOAuthTokenIssued,
        }),
      );
      return;
    }

    if (
      faultMode === "startBalanceFailure" &&
      url.pathname === "/api/v1/zcode-plan/billing/balance"
    ) {
      writeJson(response, { code: 429, msg: "Too many requests" }, 429);
      return;
    }

    if (
      providerResponsive &&
      request.method === "GET" &&
      url.pathname === "/api/v1/zcode-plan/billing/balance"
    ) {
      writeJson(
        response,
        // The recommendation depends on the target model's real quota; keep it consistent with the current model SIP uses.
        // GLM-5-Turbo has been retired; Start balance always returns GLM-5.3 and no longer switches models by this round's specs.
        buildProviderResponsiveStartBalance("GLM-5.3"),
      );
      return;
    }

    if (
      caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE &&
      request.method === "GET" &&
      url.pathname === "/api/v1/zcode-plan/billing/balance"
    ) {
      writeJson(response, {
        code: 0,
        data: { balances: [], plans: [] },
        msg: "",
        success: true,
      });
      return;
    }

    if (
      caseMode === "model-provider-plan-surface" &&
      request.method === "GET" &&
      url.pathname === "/api/v1/zcode-plan/billing/balance"
    ) {
      // The plan cross cases need a definite Start Plan entitlement; ordinary Coding Plan cases are still judged by
      // their own subscription interface, and Start entitlements must not leak into other specs.
      // Plan metadata alone, with no model quota, does not form an executable Start candidate.
      writeJson(response, buildProviderResponsiveStartBalance("GLM-5.2"));
      return;
    }

    if (url.pathname === "/api/v1/coding-plan/reset/status") {
      if (resetScenario === "multiFiveHourUse" || resetScenario === "multiFiveHourUseLagging") {
        const lag =
          resetMultiLag !== null && Date.now() < resetMultiLag.visibleAt ? resetMultiLag : null;
        const usedCount = lag ? lag.usedCount : resetMultiUsedKeys.size;
        const usedAt = lag ? lag.usedAt : resetUsedAt;
        writeJson(response, {
          code: 0,
          data: {
            available_five_hour_resets: [
              { expire_at: resetScenarioStartedAt + 3_600_000 },
              { expire_at: resetScenarioStartedAt + 7_200_000 },
            ].slice(usedCount),
            available_week_resets: [{ expire_at: resetScenarioStartedAt + 86_400_000 }],
            latest_five_hour_reset_history:
              usedCount > 0 && usedAt !== null ? { used_at: usedAt } : null,
            latest_week_reset_history: null,
            has_unread_history: lag ? lag.unread : resetMultiUnread,
          },
        });
        return;
      }
      const useConfirmed = resetUseAccepted && resetUseConfirmed;
      const hasGrantedOpportunity = resetScenario !== "emptyThenGrant" || resetOpportunityGranted;
      const availableFiveHourResets =
        resetScenario === "none" || !hasGrantedOpportunity || useConfirmed
          ? []
          : resetScenario === "existingMultiple"
            ? [
                { expire_at: resetScenarioStartedAt + 3_600_000 },
                { expire_at: resetScenarioStartedAt + 7_200_000 },
              ]
            : resetScenario === "urgentOpportunity"
              ? // E2E mock must remain urgent after the Electron restart/build barrier;
                // anchoring to scenario setup made the opportunity expire before the
                // renderer finished its first status poll on slower Air runs.
                [{ expire_at: Date.now() + 120_000 }]
              : [{ expire_at: resetScenarioStartedAt + 3_600_000 }];
      const availableWeekResets =
        resetScenario === "existingMultiple" ||
        resetScenario === "fiveHourUse" ||
        (resetScenario === "weekToggle" && resetWeekAvailable)
          ? [{ expire_at: resetScenarioStartedAt + 86_400_000 }]
          : [];
      writeJson(response, {
        code: 0,
        data: {
          available_five_hour_resets: availableFiveHourResets,
          available_week_resets: availableWeekResets,
          latest_five_hour_reset_history:
            useConfirmed && resetUsedAt !== null ? { used_at: resetUsedAt } : null,
          latest_week_reset_history: null,
          has_unread_history: useConfirmed,
        },
      });
      return;
    }

    if (url.pathname === "/api/v1/coding-plan/reset/opportunity") {
      const granted = resetScenario === "emptyThenGrant" || resetScenario === "existingMultiple";
      resetOpportunityGranted ||= granted;
      writeJson(response, {
        code: granted ? 0 : 3301,
        data: granted ? { granted: true } : { granted: false, next_try_at: Date.now() + 60_000 },
      });
      return;
    }

    if (url.pathname === "/api/v1/coding-plan/reset/use") {
      if (resetScenario === "multiFiveHourUse" || resetScenario === "multiFiveHourUseLagging") {
        const idempotencyKey = (requestBody as { idempotency_key?: unknown } | null | undefined)
          ?.idempotency_key;
        if (
          typeof idempotencyKey === "string" &&
          idempotencyKey &&
          !resetMultiUsedKeys.has(idempotencyKey)
        ) {
          if (resetScenario === "multiFiveHourUseLagging") {
            resetMultiLag = {
              usedAt: resetUsedAt,
              usedCount: resetMultiUsedKeys.size,
              unread: resetMultiUnread,
              visibleAt: Date.now() + RESET_USE_VISIBLE_LAG_MS,
            };
          }
          resetMultiUsedKeys.add(idempotencyKey);
          // used_at is strictly increasing: the client recognizes "another completion" by used_at changing.
          resetUsedAt = Math.max(Date.now(), (resetUsedAt ?? 0) + 1);
          resetMultiUnread = true;
        }
        writeJson(response, { code: 0, data: { used: true } });
        return;
      }
      resetUseAccepted = true;
      resetUseConfirmed = false;
      writeJson(response, { code: 0, data: { used: true } });
      return;
    }

    if (url.pathname === "/api/v1/coding-plan/reset/history/read") {
      resetMultiUnread = false;
      writeJson(response, { code: 0, data: null });
      return;
    }

    // A Composer switch refreshes Built-in; the default download address keeps the directory seeded this round and must not return 404.
    if (url.pathname === "/api/v1/client/configs") {
      writeJson(response, {
        code: 0,
        success: true,
        data: {
          configs: {
            ...requestSecurityClientConfig(),
            ...(offPeakTeamConfig ? { offPeak: { enable_offpeak_task: true } } : {}),
            ...extraClientConfigs,
          },
        },
      });
      return;
    }
    if (url.pathname === "/api/v1/agent/configs") {
      writeJson(response, {
        code: 0,
        data: requestSecurityAgentConfig(),
      });
      return;
    }

    if (url.pathname === "/api/anthropic/v1/messages") {
      const body = JSON.stringify(await readRequestJson(request));
      response.writeHead(200, codingPlanDefaultDataPlaneResponse.headers(body));
      response.end(codingPlanDefaultDataPlaneResponse.body(body));
      return;
    }

    if (url.pathname === "/api/biz/subscription/enterprise/v2/pricing") {
      writeJson(response, {
        code: 200,
        data: {
          productList:
            scenario === "personalOnly"
              ? []
              : [
                  {
                    productId: "product-team-a",
                    tier: "PRO",
                    subscribeMode: "CONTINUOUS",
                    subscribePeriod: "MONTHLY",
                    purchaseMethodName: "连续包月",
                    subscribed: true,
                  },
                ],
        },
      });
      return;
    }

    if (url.pathname === "/api/biz/customer/getCustomerInfo") {
      writeJson(response, {
        code: 200,
        data: {
          ...(caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE
            ? {
                avatar: "",
                customerName: "Subagent Login E2E",
                customerNumber: "subagent-login-e2e-user",
                nickName: "Subagent Login E2E",
              }
            : {}),
          organizations: [
            ...(["expiredTeam", "twoTeams"].includes(faultMode)
              ? [
                  {
                    organizationId: "org-team-b",
                    organizationName: "Active Team",
                    projects: [{ projectId: "proj-team-b", projectName: "Team B", projectType: 2 }],
                  },
                ]
              : []),
            ...(faultMode === "unavailableTeam"
              ? [
                  {
                    organizationId: "org-unavailable",
                    organizationName: "Unavailable Team",
                    projects: [
                      { projectId: "proj-unavailable", projectName: "Unavailable", projectType: 2 },
                    ],
                  },
                ]
              : []),
            {
              organizationId: "org-team-a",
              organizationName: providerResponsive ? PROVIDER_RESPONSIVE_TEAM_NAME : "Team Org",
              projects: [
                ...(scenario !== "teamOnly" ||
                caseMode === SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE ||
                caseMode === "model-provider-plan-surface"
                  ? [
                      {
                        projectId: "proj-personal-a",
                        projectName: "Personal Project",
                        projectType: 1,
                      },
                    ]
                  : []),
                {
                  projectId: "proj-team-a",
                  projectName: "Team A",
                  projectType: 2,
                },
              ],
            },
          ],
        },
      });
      return;
    }

    if (request.method === "POST" && url.pathname.endsWith("/access_tokens")) {
      projectTokenIssueAttempts++;
      if (projectTokenNetworkDown) {
        projectTokenDroppedAttempts++;
        request.socket.destroy();
        return;
      }
      // Reason: the account Provider now uses a project Token; the old fixture returned only a long-term Key, leaving personal entitlements permanently unknown.
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const expiresIn = projectTokenLifetimeSeconds;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
      projectTokenLatestExpiresAtMs = Math.max(projectTokenLatestExpiresAtMs, expiresAt * 1000);
      const token = `${encode({ alg: "HS256", typ: "JWT", sign_type: "SIGN" })}.${encode({ token_use: "project_access", api_key: "e2e-key", exp: expiresAt })}.e2e-signature`;
      writeJson(response, {
        code: 200,
        data: { enable: true, accessToken: token, tokenType: "Bearer", expiresIn, expiresAt },
      });
      return;
    }

    if (url.pathname.endsWith("/api_keys")) {
      // Bug root cause: after the Provider refactor, personal Coding Plan resolves the project Key from the personal project in customerInfo.
      // The old mock returned the Team Key only by global scenario, so even when the both scenario explicitly chose
      // the personal Provider it could not get the matching credential. The fixture must return the Key by project identity, like the server.
      const personal = url.pathname.includes("/projects/proj-personal-a/");
      if (faultMode === "unavailableTeam" && url.pathname.includes("/projects/proj-unavailable/")) {
        writeJson(
          response,
          request.method === "POST"
            ? { code: 200, success: false, msg: "暂无有效的团队套餐授权记录", data: null }
            : { code: 200, data: [] },
        );
        return;
      }
      writeJson(response, {
        code: 200,
        data: [
          {
            apiKey: personal ? "personal-ak" : "team-ak",
            keyType: personal ? 1 : 2,
            name: personal ? "zcode-api-key" : "zcode-team-api-key",
          },
        ],
      });
      return;
    }

    if (
      request.method === "POST" &&
      /^\/api\/biz\/v1\/organization\/org-team-a\/projects\/proj-(personal|team)-a\/api_keys\/(personal|team)-ak\/access_tokens$/.test(
        url.pathname,
      )
    ) {
      // Project auth has changed to short-lived Tokens; a missing issuance response would make the model catalog be judged unavailable before tool requests.
      const body = await readRequestJson<{ clientType?: string }>(request);
      if (body.clientType !== "zcode" || !request.headers.authorization?.startsWith("Bearer ")) {
        writeJson(response, { code: 400, msg: "invalid_token_request" }, 400);
        return;
      }
      const expiresIn = 600;
      const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const token = `${encode({ alg: "HS256", typ: "JWT", sign_type: "SIGN" })}.${encode({ token_use: "project_access", api_key: "e2e-key", exp: expiresAt })}.e2e-signature`;
      writeJson(response, {
        code: 200,
        data: { enable: true, accessToken: token, tokenType: "Bearer", expiresIn, expiresAt },
      });
      return;
    }

    if (
      url.pathname.endsWith("/api_keys/copy/team-ak") ||
      url.pathname.endsWith("/api_keys/copy/personal-ak")
    ) {
      const personal = url.pathname.endsWith("/api_keys/copy/personal-ak");
      writeJson(response, {
        code: 200,
        data: { secretKey: personal ? "personal-secret" : "team-secret" },
      });
      return;
    }

    if (url.pathname === "/api/biz/team/subscribe/product/querySubscribeDetail") {
      writeJson(response, {
        code: 200,
        success: true,
        data:
          scenario === "personalOnly"
            ? { hasSubscription: false }
            : {
                hasSubscription: true,
                status:
                  faultMode === "expiredTeam" &&
                  request.headers["bigmodel-project"] !== "proj-team-b"
                    ? "EXPIRED"
                    : "EFFECTIVE",
                memberGrantStatus: "VALID",
                productId: "product-team-a",
                productName: "Team Org",
                subscribeEndTime: "2027-08-25",
                subscribePeriod: "YEARLY",
              },
      });
      return;
    }

    if (url.pathname === "/api/biz/subscription/list") {
      writeJson(response, {
        code: 200,
        data:
          scenario === "teamOnly"
            ? []
            : [
                {
                  productId: "personal-coding",
                  productName: "Coding Plan",
                  // Bugfix: the provider availability check requires the subscription to be within its validity period; renewTime alone is judged as no personal entitlement.
                  inCurrentPeriod: true,
                  status: "VALID",
                  renewTime: "2026-08-01T00:00:00.000Z",
                },
              ],
      });
      return;
    }

    if (url.pathname === "/api/monitor/usage/quota/limit") {
      if (faultMode === "quotaBusinessFailure") {
        // CTP-11 phase one uses a business failure to generate a provider/unavailable snapshot, verifying the entry is stable;
        // the following detail fatal explicitly switches quotaFailure, avoiding the two semantics overwriting each other.
        writeJson(response, { code: 500, msg: "e2e quota business failure" });
        return;
      }
      if (faultMode === "quotaFailure") {
        writeJson(response, { code: 500, msg: "e2e quota transport failure" }, 500);
        return;
      }
      const isTeam = url.searchParams.get("type") === "2";
      const hasPlan = isTeam ? scenario !== "personalOnly" : scenario !== "teamOnly";
      if (!hasPlan) {
        writeJson(response, {
          code: 500,
          success: false,
          msg: "当前用户不存在coding plan",
        });
        return;
      }
      writeJson(response, {
        code: 200,
        data: {
          level: isTeam ? "team" : "pro",
          limits: [
            {
              type: "TOKENS_LIMIT",
              unit: 3,
              number: 5,
              remaining: isTeam ? 900 : 700,
              percentage: isTeam ? 10 : 30,
              nextResetTime: Date.UTC(2026, 6, 4, 10, 0),
            },
            {
              type: "TOKENS_LIMIT",
              unit: 6,
              remaining: isTeam ? 8000 : 6000,
              percentage: isTeam ? 20 : 40,
              nextResetTime: Date.UTC(2026, 6, 10, 0, 0),
            },
          ],
        },
      });
      return;
    }

    if (url.pathname === "/api/monitor/credit-usage/activity") {
      if (faultMode === "optionalActivity") {
        writeJson(response, { code: 500, msg: "e2e optional activity failure" }, 500);
        return;
      }
      writeJson(response, {
        code: 200,
        data: {
          summary: {
            totalTokens: 350720,
            peakDailyTokens: 120000,
            peakDailyTokensDate: "2026-08-16",
            totalUsageDurationMs: 5400000,
            currentStreakDays: 2,
            longestStreakDays: 4,
          },
          series: [
            {
              date: "2026-08-16",
              totalTokens: 350720,
              modelCallCount: 7,
              mcpCalls: 3,
            },
          ],
        },
      });
      return;
    }

    if (url.pathname === "/api/monitor/credit-usage/usage-detail") {
      const isModel = url.searchParams.get("usageType") === "MODEL";
      writeJson(response, {
        code: 200,
        data: isModel
          ? {
              summary: {
                cacheHitRate: { value: 0.893, trend: 0.12 },
                totalCredits: { value: 28.95, trend: -0.2 },
                averageDailyCredits: { value: 4.13, trend: 0 },
              },
              modelUsage: {
                xTime: ["2026-08-16"],
                modelDataList: [
                  {
                    modelName: "glm-credit-e2e",
                    totalTokens: 350720,
                    totalCredits: 28.95,
                    totalCreditsUsage: [28.95],
                    totalTokensUsage: [350720],
                    cachedInputCreditsUsage: [17.68],
                    uncachedInputCreditsUsage: [8.63],
                    outputCreditsUsage: [2.64],
                    cachedInputTokensUsage: [200000],
                    uncachedInputTokensUsage: [100000],
                    outputTokensUsage: [50720],
                    sortOrder: 1,
                  },
                ],
              },
            }
          : {
              summary: {
                cacheHitRate: { value: null },
                totalCredits: { value: 1, trend: 0.5 },
                averageDailyCredits: { value: 0.2, trend: 0.1 },
              },
              mcpUsage: {
                xTime: ["2026-08-16"],
                mcpDataList: [
                  {
                    mcpCode: "e2e-search",
                    mcpName: "E2E Search MCP",
                    creditsUsage: [1],
                    mcpCallCount: [3],
                    totalUsageCount: 3,
                    totalCredits: 1,
                    sortOrder: 1,
                  },
                ],
              },
            },
      });
      return;
    }

    if (url.pathname === "/api/monitor/usage/model-performance-day") {
      writeJson(response, {
        code: 200,
        data: {
          x_time: ["2026-08-16"],
          proMaxDecodeSpeed: [125.4],
          liteDecodeSpeed: [55.2],
        },
      });
      return;
    }

    if (url.pathname === "/api/monitor/usage/model-usage") {
      const isTeam = url.searchParams.get("type") === "2";
      writeJson(response, {
        code: 200,
        data: {
          x_time: ["2026-07-01", "2026-07-02"],
          granularity: "daily",
          totalUsage: {
            totalModelCallCount: 2,
            totalTokensUsage: isTeam ? 3210 : 1230,
          },
          modelDataList: [
            {
              modelName: isTeam ? "glm-team-e2e" : "glm-personal-e2e",
              sortOrder: 1,
              tokensUsage: isTeam ? [1200, 2010] : [500, 730],
              totalTokens: isTeam ? 3210 : 1230,
            },
          ],
          modelSummaryList: [
            {
              modelName: isTeam ? "glm-team-e2e" : "glm-personal-e2e",
              sortOrder: 1,
              totalTokens: isTeam ? 3210 : 1230,
            },
          ],
        },
      });
      return;
    }

    if (url.pathname === "/api/monitor/usage/tool-usage") {
      const isTeam = url.searchParams.get("type") === "2";
      writeJson(response, {
        code: 200,
        data: {
          x_time: ["2026-07-01", "2026-07-02"],
          granularity: "daily",
          toolDataList: [
            {
              toolCode: isTeam ? "team-search" : "personal-search",
              toolName: isTeam ? "Team Search" : "Personal Search",
              sortOrder: 1,
              usageCount: isTeam ? [2, 3] : [1, 1],
              totalUsageCount: isTeam ? 5 : 2,
            },
          ],
          toolSummaryList: [
            {
              toolCode: isTeam ? "team-search" : "personal-search",
              toolName: isTeam ? "Team Search" : "Personal Search",
              sortOrder: 1,
              totalUsageCount: isTeam ? 5 : 2,
            },
          ],
        },
      });
      return;
    }

    writeJson(response, { code: 404, msg: `Unhandled mock path: ${url.pathname}` }, 404);
  });

  await new Promise<void>((resolveStart) => {
    codingPlanTeamMockServer?.listen(0, "127.0.0.1", resolveStart);
  });
  const address = codingPlanTeamMockServer.address() as AddressInfo;
  codingPlanTeamMockBaseUrl = `http://127.0.0.1:${address.port}`;
  applyCodingPlanTeamMockEnv(process.env, codingPlanTeamMockBaseUrl);
  applyZaiBusinessTeamMockEnv(process.env, codingPlanTeamMockBaseUrl, specs);
}

async function isCodingPlanTeamMockAlive(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/__e2e/coding-plan/team-health`, {
      signal: AbortSignal.timeout(2_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function configureCodingPlanTeamMockForSpecs(specs: string[]) {
  if (!shouldUseCodingPlanTeamMock(specs)) {
    return;
  }
  const baseUrl =
    codingPlanTeamMockBaseUrl || process.env.SPARK_E2E_CODING_PLAN_MOCK_URL?.trim() || "";
  if (!baseUrl) {
    throw new Error("coding plan mock case mode 配置失败：mock URL 未初始化");
  }
  const mode = isSubagentCodingPlanLoginCatalogStaleSpec(specs)
    ? SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_MODE
    : isModelProviderPlanSurfaceSpec(specs)
      ? "model-provider-plan-surface"
      : "default";
  const providerResponsive = workerSpecsContain(
    specs,
    "conversation-session-start-plan-independent.test.ts",
  );
  // PTN cases need a short-lived PAT issued from Electron's first launch; an in-case restart resets again through case-mode,
  // so it can only be handed down per spec, otherwise a long-lived PAT cached at startup would make offline take the old PAT downgrade path.
  const projectTokenLifetimeSeconds = workerSpecsContain(
    specs,
    "conversation-session-project-token-network-retry.test.ts",
  )
    ? 3
    : undefined;
  const response = await fetch(`${baseUrl}/__e2e/coding-plan/case-mode`, {
    body: JSON.stringify({
      mode,
      offPeakTeam: isOffPeakTeamPlanSpec(specs),
      providerResponsive,
      projectTokenLifetimeSeconds,
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) {
    throw new Error(`coding plan mock case mode 配置失败：status=${response.status} mode=${mode}`);
  }
}

async function stopCodingPlanTeamMock() {
  await offPeakTeamGateway?.close();
  offPeakTeamGateway = null;
  if (codingPlanTeamMockServer) {
    await new Promise<void>((resolveStop) => {
      codingPlanTeamMockServer?.close(() => resolveStop());
    });
    codingPlanTeamMockServer = null;
  }
  if (codingPlanDataPlaneProxy) {
    await codingPlanDataPlaneProxy.stop();
    codingPlanDataPlaneProxy = null;
  }
  // Bugfix: the shared env must not be deleted unconditionally. In beforeSession the budget/catalog mock injects before this function,
  // so SPARK_BASE_URL etc. would be deleted by mistake, making those specs' Electron hit the real domain.
  // Clear only keys whose "current value still points at this mock": this both removes the pollution runnerEnv seeded into non-team workers,
  // and leaves alone values just written by other mock families.
  const ownedBaseUrl =
    codingPlanTeamMockBaseUrl || process.env[CODING_PLAN_TEAM_MOCK_BASE_URL_ENV]?.trim() || "";
  codingPlanTeamMockBaseUrl = "";
  if (!ownedBaseUrl) {
    return;
  }
  clearCodingPlanTeamMockEnv(process.env, ownedBaseUrl);
}

const HIGHSPEED_DATA_PLANE_FIXTURE_PATHS = [
  "test/e2e/fixtures/upstream/conversation-session/conversation-session-highspeed-card.json",
  "test/e2e/fixtures/upstream/conversation-session/conversation-session-highspeed-card-draw-timeout.json",
  "test/e2e/fixtures/upstream/conversation-session/conversation-session-highspeed-card-draw-miss.json",
  "test/e2e/fixtures/upstream/conversation-session/conversation-session-highspeed-card-fallback-unlocks-model.json",
  "test/e2e/fixtures/upstream/auth-config/highspeed-owner-ui-race.json",
];

async function readDataPlaneTurnFixtures(path: string): Promise<DataPlaneTurnFixture[]> {
  return (
    JSON.parse(await readFile(resolve(DESKTOP_DIR, path), "utf8")) as {
      fixtures: DataPlaneTurnFixture[];
    }
  ).fixtures;
}

/** MCP replay hit counts are per session; before the fix, a reused proxy carried over the previous session's counts, and on retry the fixture was exhausted early. */
const mcpFixtureCounts = new Map<string, number>();
/** SSE error returned when a replay misses; before the fix it threw in the request end listener, so the exception landed in the runner process rather than in the case. */
const MCP_FIXTURE_MISS_BODY = `event: error\ndata: ${JSON.stringify({
  type: "error",
  error: { type: "invalid_request_error", message: "No matching MCP data-plane fixture" },
})}\n\n`;

async function startCodingPlanDataPlaneProxy(specs: readonly string[]) {
  mcpFixtureCounts.clear();
  // The data plane starts per current worker; ToolSearch in a mixed batch does not affect other account cases.
  if (!shouldPrepareCodingPlanTeamMock(specs)) return;
  // ToolSearch's multi-round replies use the main capture proxy, avoiding two proxies overwriting the same network settings.
  if (specs.some((spec) => spec.includes("conversation-session-toolsearch"))) return;
  if (codingPlanDataPlaneProxy) {
    for (const [key, value] of Object.entries(codingPlanDataPlaneProxy.env)) {
      process.env[key] = value;
    }
    return;
  }
  const startIndependentFixtures = specs.some((spec) =>
    spec.includes("conversation-session-start-plan-independent.test.ts"),
  )
    ? await readDataPlaneTurnFixtures(
        "test/e2e/fixtures/upstream/conversation-session/conversation-session-start-plan-independent.json",
      )
    : null;
  // Every round of requests in the Highspeed draw case goes through the Team Coding Plan's built-in HTTPS Endpoint (spec §7);
  // a static body cannot distinguish rounds, so a multi-round case would be judged done at the first round; replay must be marked per round.
  const highspeedFixtures = specs.some(
    (spec) =>
      spec.includes("conversation-session-highspeed-card") ||
      spec.includes("highspeed-owner-ui-race.test.ts"),
  )
    ? (
        await Promise.all(
          HIGHSPEED_DATA_PLANE_FIXTURE_PATHS.map((path) => readDataPlaneTurnFixtures(path)),
        )
      ).flat()
    : null;
  const mcpFixtures = specs.some((spec) =>
    spec.includes("conversation-session-mcp-async-startup-wait.test.ts"),
  )
    ? await readDataPlaneTurnFixtures(
        "test/e2e/fixtures/upstream/conversation-session/conversation-session-mcp-async-startup-wait.json",
      )
    : null;
  // Local still goes through the main replay; Native uses the existing Account HTTPS capture chain and the same case fixture.
  const mcpResponse = mcpFixtures
    ? (body: string) => {
        const request = JSON.parse(body) as ToolSearchRequest;
        // History keeps old markers forever; reuse the replay rules and count constraints, and do not infer the stage separately from the full text.
        const index = findFixtureIndex(
          mcpFixtures,
          { method: "POST", path: "/api/anthropic/v1/messages" },
          body,
          request,
          mcpFixtureCounts,
        );
        const fixture = mcpFixtures[index];
        if (!fixture) {
          console.error("[e2e] No matching MCP data-plane fixture");
          return MCP_FIXTURE_MISS_BODY;
        }
        mcpFixtureCounts.set(fixture.id, (mcpFixtureCounts.get(fixture.id) ?? 0) + 1);
        return fixture.response.body;
      }
    : undefined;
  codingPlanDataPlaneProxy = await startE2ENetworkCaptureProxy({
    artifactPath: CODING_PLAN_DATA_PLANE_ARTIFACT_PATH,
    caDir: E2E_CODING_PLAN_DATA_PLANE_CA_DIR,
    // SR87 taking the first body directly would bypass the matcher and return the title as the main request SSE too; share the real replay entry with the controlled stream.
    requestRedirects: specs.some(
      (spec) =>
        spec.includes("conversation-session-highspeed-queue-edit.test.ts") ||
        spec.includes("conversation-session-model-provider-effective-selection.test.ts"),
    )
      ? [
          {
            host: "open.bigmodel.cn",
            path: "/api/anthropic/v1/messages",
            targetUrl: `${upstreamE2EBaseUrl}/messages`,
          },
        ]
      : [],
    responseMocks: [
      // With signing on by default, the Account cases' test credentials also initiate a handshake; a local response avoids hitting production.
      {
        host: "open.bigmodel.cn",
        method: "POST",
        path: "/api/paas/c1f3a7e2/v2/client",
        body: JSON.stringify({ code: 500, msg: "E2E handshake unavailable" }),
      },
      ...(startIndependentFixtures
        ? [
            {
              host: "start154-e2e.invalid",
              method: "POST",
              path: "/v1/messages",
              ...createCodingPlanDataPlaneResponse(startIndependentFixtures, {
                fallbackBody: CODING_PLAN_MODEL_SSE_BODY,
                title: { id: "start154-title", text: "Start154 checks" },
              }),
            },
          ]
        : []),
      {
        ...(mcpResponse
          ? { body: mcpResponse, headers: dataPlaneResponseHeaders }
          : highspeedFixtures
            ? createCodingPlanDataPlaneResponse(highspeedFixtures, {
                fallbackBody: CODING_PLAN_MODEL_SSE_BODY,
                title: { id: "highspeed-title", text: '{"title":"Highspeed draw"}' },
              })
            : codingPlanDefaultDataPlaneResponse),
        host: "open.bigmodel.cn",
        method: "POST",
        path: "/api/anthropic/v1/messages",
      },
    ],
  });
  for (const [key, value] of Object.entries(codingPlanDataPlaneProxy.env)) {
    process.env[key] = value;
  }
}

async function readRequestJson<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  await new Promise<void>((resolveRead) => {
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolveRead());
  });
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function writeJson(response: ServerResponse, payload: unknown, statusCode = 200) {
  response.statusCode = statusCode;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.end(JSON.stringify(payload));
}

async function startUpstreamCaptureProxy(specs: readonly string[]) {
  const toolSearchFixture = specs.some((spec) => spec.includes("conversation-session-toolsearch"));
  if (!toolSearchFixture) assertUpstreamCaptureConfig();
  const toolSearchSpec = specs.find((spec) => spec.includes("conversation-session-toolsearch"));
  const toolSearchResponses = toolSearchSpec
    ? await loadToolSearchResponses(
        toolSearchSpec
          .replaceAll("\\", "/")
          .split("/")
          .at(-1)!
          .replace(/\.test\.ts$/, ""),
      )
    : undefined;
  const apiKey = toolSearchFixture ? E2E_PROVIDER_REPLAY_API_KEY : readE2EProviderApiKey();
  const responseMocks = requestSecurityCaptureMocks(process.env, e2eProviderPresetName);
  upstreamCaptureProxy = await startE2ENetworkCaptureProxy({
    artifactPath: UPSTREAM_CAPTURE_ARTIFACT_PATH,
    // Bugfix: beforeSession resets .e2e-home after starting the capture proxy;
    // If the CA lived under .e2e-home it would be deleted, and the agent would then hit ENOENT reading SPARK_AGENT_CA_CERT.
    caDir: E2E_NETWORK_CAPTURE_CA_DIR,
    recordResponseChunkTimeline: true,
    responseChunkTimelineLimitBytes: UPSTREAM_CAPTURE_RESPONSE_CHUNK_TIMELINE_BYTES,
    responsePreviewLimitBytes: UPSTREAM_CAPTURE_RESPONSE_PREVIEW_BYTES,
    responseMocks: toolSearchFixture
      ? [
          ...(responseMocks ?? []),
          // With signing on by default, ToolSearch's fake credentials also handshake; they share the local failure-response boundary with the Account cases.
          {
            host: "open.bigmodel.cn",
            method: "POST",
            path: "/api/paas/c1f3a7e2/v2/client",
            body: JSON.stringify({ code: 500, msg: "E2E handshake unavailable" }),
          },
          {
            body: (body) =>
              toolSearchResponses!.get(
                toolSearchResponseStage(JSON.parse(body) as ToolSearchRequest),
              ).response.body,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
            host: "open.bigmodel.cn",
            method: "POST",
            path: "/api/anthropic/v1/messages",
          },
        ]
      : responseMocks,
  });
  process.env.E2E_PROVIDER_API_KEY = apiKey;
  upstreamE2EBaseUrl = e2eProviderPreset.baseUrl;

  // Fix reason: capture mode is used to update fixed fixtures and needs real upstream responses and request capture;
  // the default replay mode does not come here, keeping fixed regressions free of network, balance and rate-limit effects.
  for (const [key, value] of Object.entries(upstreamCaptureProxy.env)) {
    process.env[key] = value;
  }
  process.env.E2E_PROVIDER_CAPTURE_MODE = "capture";
  process.env.E2E_PROVIDER_CAPTURE_PATH = upstreamCaptureProxy.artifactPath;
  process.env.E2E_PROVIDER_CAPTURE_PROXY_URL = upstreamCaptureProxy.proxyUrl;
  process.env.E2E_PROVIDER_EXPECTED_HOST = e2eProviderPreset.expectedHost;
  process.env.E2E_PROVIDER_EXPECTED_PROTOCOL = e2eProviderPreset.expectedProtocol;
  process.env.E2E_PROVIDER_RUNTIME_BASE_URL = e2eProviderPreset.baseUrl;
  recordRequestSecurityCaptureMode(process.env, Boolean(responseMocks));
  writeUpstreamE2ERuntimeFile("capture", e2eProviderPreset.baseUrl);
}

function writeUpstreamE2ERuntimeFile(mode: "capture" | "replay", baseUrl: string) {
  // Fix reason: env set inside a WDIO hook cannot always be read reliably by all spec code;
  // expose this round's proxy address through a runtime file, preventing custom provider cases from misreading an old CLI config port.
  mkdirSync(E2E_NETWORK_CAPTURE_DIR, { recursive: true });
  writeFileSync(
    E2E_PROVIDER_RUNTIME_FILE,
    JSON.stringify(
      {
        artifactPath: process.env.E2E_PROVIDER_CAPTURE_PATH ?? "",
        baseUrl,
        mode,
      },
      null,
      2,
    ),
  );
}

async function stopUpstreamE2EHttp() {
  if (!upstreamCaptureProxy) {
    if (upstreamReplayServer) {
      await upstreamReplayServer.stop();
      upstreamReplayServer = null;
    }
    return;
  }
  await upstreamCaptureProxy.stop();
  upstreamCaptureProxy = null;
  if (upstreamReplayServer) {
    await upstreamReplayServer.stop();
    upstreamReplayServer = null;
  }
}

async function startCodingPlanUpgradeE2EMock(
  specs: string[] = [],
  options: { prepareForBuild?: boolean } = {},
) {
  const resolvedScenario = resolveCodingPlanUpgradeMockScenario(specs);
  const scenario =
    resolvedScenario ??
    (options.prepareForBuild && shouldPrepareCodingPlanUpgradeMockForBuild(specs)
      ? "webview-refresh-provider"
      : null);
  if (!scenario) {
    await stopCodingPlanUpgradeE2EMock();
    return;
  }
  const preparedBaseUrl = process.env[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV]?.trim();
  const mockOptions = { marketingTouch: specs.some((spec) => spec.includes("marketing-touch-")) };
  if (!codingPlanUpgradeMockServer && preparedBaseUrl) {
    await resetCodingPlanUpgradeMockServer(preparedBaseUrl, scenario, mockOptions);
    applyCodingPlanUpgradeMockEnv(process.env, preparedBaseUrl);
    return;
  }
  if (codingPlanUpgradeMockServer) {
    await resetCodingPlanUpgradeMockServer(
      codingPlanUpgradeMockServer.baseUrl,
      scenario,
      mockOptions,
    );
    applyCodingPlanUpgradeMockEnv(process.env, codingPlanUpgradeMockServer.baseUrl);
    return;
  }
  codingPlanUpgradeMockServer = await startCodingPlanUpgradeMockServer(scenario, mockOptions);
  process.env[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV] = codingPlanUpgradeMockServer.baseUrl;
  applyCodingPlanUpgradeMockEnv(process.env, codingPlanUpgradeMockServer.baseUrl);
}

// Off-peak task E2E: when an off-peak spec matches, start the in-process mock gateway (SPARK_OFFPEAK_MOCK=1),
// the host inherits the worker env, auto-starts the gateway and forces the rollout on; management GUI specs keep tickets briefly queued,
// preventing creation from persisting and waking the scheduler, which would dispatch a model request before the UI can act.
async function startOffPeakE2EMock(specs: string[] = []): Promise<void> {
  const isOffPeakSpec = specs.some((spec) => spec.includes("off-peak") || spec.includes("offpeak"));
  if (isOffPeakTeamPlanSpec(specs)) {
    delete process.env.SPARK_OFFPEAK_MOCK;
    const port = Number(process.env.SPARK_OFFPEAK_MOCK_PORT);
    if (!port) throw new Error("Team 闲时 E2E 网关未由 launcher 准备");
    await materializeOffPeakMockSparkBuiltinProviderConfig(port, "GLM-5.3");
    process.env.SPARK_BUILTIN_PROVIDER_CONFIG_FILE = E2E_OFFPEAK_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE;
    return;
  }
  if (isOffPeakSpec) {
    process.env.SPARK_OFFPEAK_MOCK = "1";
    process.env.SPARK_ALLOW_DEV_MOCKS = "1";
    process.env.SPARK_OFFPEAK_MOCK_PORT = "45197";
    const isSubagentInheritanceSpec = isOffPeakSubagentModelInheritanceSpec(specs);
    const isInvalidTicketSpec = isOffPeakInvalidTicketSpec(specs);
    // Management cases delay ready; OP10 must really run scheduler->turn->child, so it is ready as soon as a number is taken.
    process.env.SPARK_OFFPEAK_MOCK_READY_DELAY_MS =
      isSubagentInheritanceSpec || isInvalidTicketSpec ? "0" : "60000";
    process.env.SPARK_OFFPEAK_MOCK_READY_TTL_MS = "600000";
    process.env.SPARK_OFFPEAK_MOCK_ACTIVE_MS = "600000";
    process.env.SPARK_OFFPEAK_MOCK_NEXT_POLL_S = "1";
    if (isSubagentInheritanceSpec) {
      process.env.SPARK_OFFPEAK_MOCK_SCENARIO = "foreground-subagents";
    } else if (isInvalidTicketSpec) {
      process.env.SPARK_OFFPEAK_MOCK_SCENARIO = "invalid-ticket";
    } else if (
      specs.some((spec) =>
        spec.includes("conversation-session-offpeak-create-existing-session.test.ts"),
      )
    ) {
      // The bound session reuses the existing fixed-text response and keeps the queued editing window; capture mode would continue
      // forwarding upstream, which does not suit this case's offline reply. The fixture matches only one child marker and creates no subtask.
      process.env.SPARK_OFFPEAK_MOCK_SCENARIO = "foreground-subagents";
    } else {
      delete process.env.SPARK_OFFPEAK_MOCK_SCENARIO;
    }
    // D39 regression spec: a dedicated availability returns false + next_take_at, verifying the renderer
    // greys out early using the server snapshot; the other off-peak specs keep availability=true.
    const isLimitPreGateSpec = specs.some((spec) => spec.includes("off-peak-limit-pre-gate"));
    if (isLimitPreGateSpec) {
      process.env.SPARK_OFFPEAK_MOCK_AVAILABILITY_BLOCK_MS = "3600000";
    } else {
      delete process.env.SPARK_OFFPEAK_MOCK_AVAILABILITY_BLOCK_MS;
    }
    await materializeOffPeakMockSparkBuiltinProviderConfig(
      Number(process.env.SPARK_OFFPEAK_MOCK_PORT),
      isSubagentInheritanceSpec ? "GLM-5.3" : "GLM-5.2",
    );
    process.env.SPARK_BUILTIN_PROVIDER_CONFIG_FILE = E2E_OFFPEAK_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE;
  } else {
    delete process.env.SPARK_OFFPEAK_MOCK;
    delete process.env.SPARK_OFFPEAK_MOCK_AVAILABILITY_BLOCK_MS;
    delete process.env.SPARK_OFFPEAK_MOCK_PORT;
    delete process.env.SPARK_OFFPEAK_MOCK_SCENARIO;
    if (INITIAL_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE) {
      process.env.SPARK_BUILTIN_PROVIDER_CONFIG_FILE = INITIAL_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE;
    } else {
      delete process.env.SPARK_BUILTIN_PROVIDER_CONFIG_FILE;
    }
  }
}

async function materializeOffPeakMockSparkBuiltinProviderConfig(
  port: number,
  modelId: string,
): Promise<void> {
  const sourcePath = resolve(REPO_ROOT, "config/provider/zcode-builtin.json");
  const document = JSON.parse(await readFile(sourcePath, "utf8")) as {
    config?: {
      providerConfigRules?: {
        providerRules?: Array<{
          providerId: string;
          config: { api?: { baseUrl?: string }; builtinModelIds?: string[] };
        }>;
      };
    };
  };
  const offPeakProviderIds = [
    "account:zai-offpeak-idle-plan",
    "account:bigmodel-offpeak-idle-plan",
  ];
  for (const providerId of offPeakProviderIds) {
    // Built-in has converged to a rules list; the old fixture reading providers would report a missing api before startup.
    const offPeakProvider = document.config?.providerConfigRules?.providerRules?.find(
      (rule) => rule.providerId === providerId,
    )?.config;
    if (!offPeakProvider?.api) {
      throw new Error(`ZCode Built-in Config 缺少 ${providerId}.api`);
    }
    offPeakProvider.api.baseUrl = `http://127.0.0.1:${port}/api/v1/off-peak/anthropic`;
    // The single-model allowlist of the original off-peak fixture should migrate to the current Built-in input, and must not keep depending on the retired
    // client-config models field; only this E2E's isolated file is modified, the production list is unchanged.
    offPeakProvider.builtinModelIds = [modelId];
  }
  await mkdir(resolve(E2E_OFFPEAK_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, ".."), {
    recursive: true,
  });
  await writeFile(
    E2E_OFFPEAK_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE,
    `${JSON.stringify(document, null, 2)}\n`,
    "utf8",
  );
}

// Highspeed E2E uses Host's built-in deterministic transport; inject the scenario per spec, preventing ordinary sessions
// in the default test suite from accidentally drawing a card. This variable must be set before Electron starts so Host can assemble the mock.
function configureHighspeedE2EMock(specs: string[] = []): void {
  const scenario = resolveHighspeedE2EMockScenario(specs);
  if (scenario) {
    process.env[HIGHSPEED_MOCK_SCENARIO_ENV] = scenario;
  } else {
    delete process.env[HIGHSPEED_MOCK_SCENARIO_ENV];
  }
}

async function stopCodingPlanUpgradeE2EMock() {
  const ownedBaseUrl =
    codingPlanUpgradeMockServer?.baseUrl ??
    process.env[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV]?.trim() ??
    "";
  if (!codingPlanUpgradeMockServer) {
    if (ownedBaseUrl) {
      clearCodingPlanUpgradeMockEnv(process.env, ownedBaseUrl);
    }
    restoreE2EProviderEndpointEnv();
    return;
  }
  await codingPlanUpgradeMockServer.stop();
  codingPlanUpgradeMockServer = null;
  clearCodingPlanUpgradeMockEnv(process.env, ownedBaseUrl);
  restoreE2EProviderEndpointEnv();
}

function restoreE2EProviderEndpointEnv() {
  const endpointEnv = getE2EProviderEndpointEnv(
    configuredE2ESpecs,
    e2eProviderPresetName,
    upstreamE2EHttpMode,
  );
  if (Object.keys(endpointEnv).length > 0) {
    // Fix reason: every beforeSession round runs mock cleanup; the request-safety capture and live-team's
    // production control plane selection must be restored, otherwise production credentials would be sent to the test domain.
    Object.assign(process.env, endpointEnv);
    return;
  }
  restoreRequestSecurityEndpointEnv(process.env, e2eProviderPresetName, upstreamE2EHttpMode);
}

async function startModelContextBudgetConfigE2EMock(specs: string[] = []) {
  const scenario = resolveModelContextBudgetConfigMockScenario(specs);
  if (!scenario) {
    await stopModelContextBudgetConfigE2EMock();
    return;
  }
  if (modelContextBudgetConfigMockServer?.scenario !== scenario) {
    await stopModelContextBudgetConfigE2EMock();
    modelContextBudgetConfigMockServer = await startModelContextBudgetConfigMockServer(scenario);
  }
  process.env.SPARK_BASE_URL = modelContextBudgetConfigMockServer.baseUrl;
  process.env.SPARK_TEST_BASE_URL = modelContextBudgetConfigMockServer.baseUrl;
  process.env.SPARK_ENDPOINT_ORIGIN = modelContextBudgetConfigMockServer.baseUrl;
}

async function stopModelContextBudgetConfigE2EMock() {
  if (!modelContextBudgetConfigMockServer) {
    return;
  }
  await modelContextBudgetConfigMockServer.stop();
  modelContextBudgetConfigMockServer = null;
  delete process.env.SPARK_BASE_URL;
  delete process.env.SPARK_TEST_BASE_URL;
  delete process.env.SPARK_ENDPOINT_ORIGIN;
}

async function startDynamicWorkflowConfigE2EMock(specs: string[] = []) {
  const scenario = resolveDynamicWorkflowConfigMockScenario(specs);
  if (!scenario) {
    await stopDynamicWorkflowConfigE2EMock();
    return;
  }
  if (dynamicWorkflowConfigMockServer?.scenario !== scenario) {
    await stopDynamicWorkflowConfigE2EMock();
    dynamicWorkflowConfigMockServer = await startDynamicWorkflowConfigMockServer(scenario);
  }
  applyDynamicWorkflowConfigMockEnv(process.env, dynamicWorkflowConfigMockServer.baseUrl);
}

async function stopDynamicWorkflowConfigE2EMock() {
  if (!dynamicWorkflowConfigMockServer) {
    return;
  }
  const baseUrl = dynamicWorkflowConfigMockServer.baseUrl;
  await dynamicWorkflowConfigMockServer.stop();
  dynamicWorkflowConfigMockServer = null;
  clearDynamicWorkflowConfigMockEnv(process.env, baseUrl);
}

async function startClientScenesE2EMockIfNeeded(specs: string[] = []) {
  if (!shouldUseClientScenesMock(specs)) {
    await stopClientScenesE2EMock();
    return;
  }
  clientScenesMockServer ??= await startClientScenesMockServer();
  applyClientScenesMockEnv(process.env, clientScenesMockServer.baseUrl);
}

async function stopClientScenesE2EMock() {
  if (!clientScenesMockServer) {
    return;
  }
  const baseUrl = clientScenesMockServer.baseUrl;
  await clientScenesMockServer.stop();
  clientScenesMockServer = null;
  clearClientScenesMockEnv(process.env, baseUrl);
}

async function startPluginCdnZipFixtureIfNeeded(specs: string[] = []) {
  if (!shouldUsePluginCdnZipMarketplaceFixture(specs)) {
    return;
  }
  pluginCdnZipFixtureServer ??= await startPluginCdnZipFixtureServer(specs);
}

async function stopPluginCdnZipFixture() {
  await stopPluginCdnZipFixtureServer(pluginCdnZipFixtureServer ?? undefined);
  pluginCdnZipFixtureServer = null;
}

async function armCurrentElectronAppQuit(stage: string) {
  currentE2EElectronAppPid = null;
  try {
    const result = (await browser.electron.execute((electron) => {
      const currentAppPid = process.pid;
      const appName = electron.app.getName();
      if (appName !== "ZCode E2E") {
        return {
          appName,
          appPid: currentAppPid,
          armedWindowCount: 0,
        };
      }

      const appWindows = electron.BrowserWindow.getAllWindows();
      let quitRequested = false;
      const requestQuitAfterDriverClose = () => {
        if (quitRequested || electron.BrowserWindow.getAllWindows().length > 0) {
          return;
        }
        quitRequested = true;
        electron.app.quit();
      };

      // Fix reason: calling app.quit directly in after makes the renderer vanish before ChromeDriver's
      // deleteSession, and ChromeDriver then times out waiting on an invalid browsing context.
      // Here only a one-shot listener is attached to the current process and current window; deleteSession closes the window first,
      // then the app.quit before-quit chain reclaims host/agent. There is no cross-session timer.
      for (const appWindow of appWindows) {
        appWindow.once("closed", requestQuitAfterDriverClose);
      }
      return {
        appName,
        appPid: currentAppPid,
        armedWindowCount: appWindows.length,
      };
    })) as {
      appName?: string;
      appPid?: number;
      armedWindowCount?: number;
    };

    currentE2EElectronAppPid = typeof result.appPid === "number" ? result.appPid : null;
    if (!result.armedWindowCount) {
      writeE2ECleanupWarning(
        `${stage}: skip app quit barrier because current Electron app is ${result.appName ?? "unknown"} or has no windows`,
      );
      return;
    }
  } catch (error) {
    writeE2ECleanupWarning(`${stage}: app quit barrier failed: ${formatErrorMessage(error)}`);
  }
}

async function cleanupE2EElectronProcesses(
  stage: string,
  {
    requireExit = false,
    waitForGracefulExit = false,
  }: { requireExit?: boolean; waitForGracefulExit?: boolean } = {},
) {
  try {
    // Fix reason: after has already recorded the current Electron main PID; the normal path first waits on/reclaims the known root process,
    // avoiding every worker repeatedly launching PowerShell/CIM to scan the whole machine's process tree under high concurrency.
    // The final runId/HOME scan remains a strict barrier and catches the host/agent left behind after the main process exits.
    let targetPids =
      currentE2EElectronAppPid !== null && isProcessAlive(currentE2EElectronAppPid)
        ? [currentE2EElectronAppPid]
        : listCurrentE2EProcessPids();
    if (waitForGracefulExit && targetPids.length > 0) {
      // Fix reason: when app.quit is issued ChromeDriver still holds the session, and the main process usually can only exit after
      // deleteSession; afterSession is the correct barrier position for waiting on natural exit.
      await waitForProcessesExit(targetPids, E2E_ELECTRON_APP_QUIT_TIMEOUT_MS);
      targetPids = targetPids.filter((pid) => isProcessAlive(pid));
      if (targetPids.length === 0) {
        targetPids = listCurrentE2EProcessPids();
      }
    }
    if (targetPids.length === 0) {
      return;
    }

    writeE2ECleanupWarning(
      `${stage}: force terminating leftover Electron e2e pids=${targetPids.join(",")}`,
    );
    if (process.platform === "win32") {
      forceTerminateWindowsProcesses(targetPids);
      await waitForProcessesExit(targetPids, E2E_ELECTRON_FORCE_KILL_GRACE_MS);
    } else {
      terminatePosixProcesses(targetPids, "SIGTERM");
      await waitForProcessesExit(targetPids, E2E_ELECTRON_FORCE_KILL_GRACE_MS);
      const remainingAfterTerm = targetPids.filter((pid) => isProcessAlive(pid));
      terminatePosixProcesses(remainingAfterTerm, "SIGKILL");
      await waitForProcessesExit(remainingAfterTerm, E2E_ELECTRON_FORCE_KILL_GRACE_MS);
    }

    const remainingPids = listCurrentE2EProcessPids();
    if (remainingPids.length > 0) {
      throw new Error(`E2E process exit barrier failed, remaining pids=${remainingPids.join(",")}`);
    }
  } catch (error) {
    writeE2ECleanupWarning(
      `${stage}: leftover Electron cleanup failed: ${formatErrorMessage(error)}`,
    );
    if (requireExit) {
      throw error;
    }
  }
}

function listCurrentE2EProcessPids() {
  const detectedPids = listE2EProcessTreePids({
    chromiumProfileRootDir: E2E_CHROMIUM_USER_DATA_ROOT_DIR,
    homeDir: E2E_HOME_DIR,
    runId: E2E_RUN_ID,
  });
  if (
    currentE2EElectronAppPid !== null &&
    currentE2EElectronAppPid !== process.pid &&
    isProcessAlive(currentE2EElectronAppPid)
  ) {
    detectedPids.push(currentE2EElectronAppPid);
  }
  return [...new Set(detectedPids)];
}

async function cleanupE2EDirectory(stage: string, userDataDir: string, requireRemoved = false) {
  try {
    await rm(userDataDir, {
      force: true,
      maxRetries: process.platform === "win32" ? 3 : 1,
      recursive: true,
      retryDelay: 300,
    });
    if (existsSync(userDataDir)) {
      throw new Error(`E2E directory still exists: ${userDataDir}`);
    }
  } catch (error) {
    writeE2ECleanupWarning(
      `${stage}: E2E directory cleanup failed (${userDataDir}): ${formatErrorMessage(error)}`,
    );
    if (requireRemoved) {
      throw error;
    }
  }
}

function forceTerminateWindowsProcesses(pids: number[]) {
  if (pids.length === 0) {
    return;
  }
  try {
    // Fix reason: the target set contains parent and child PIDs of the same Electron tree; running `/T` per PID
    // would recursively kill the same tree repeatedly, and under multiple shards amplify taskkill process-creation overhead.
    execFileSync("taskkill", buildWindowsTaskkillArgs(pids), {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch (error) {
    const alivePids = pids.filter((pid) => isProcessAlive(pid));
    if (alivePids.length > 0) {
      writeE2ECleanupWarning(
        `taskkill failed for pids=${alivePids.join(",")}: ${formatErrorMessage(error)}`,
      );
    }
  }
}

function terminatePosixProcesses(pids: number[], signal: NodeJS.Signals) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch (error) {
      if (isProcessAliveError(error)) {
        writeE2ECleanupWarning(`${signal} failed for pid=${pid}: ${formatErrorMessage(error)}`);
      }
    }
  }
}

async function waitForProcessesExit(pids: number[], timeoutMs: number) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (pids.every((pid) => !isProcessAlive(pid))) {
      return true;
    }
    await waitE2EDelay(100);
  }
  return pids.every((pid) => !isProcessAlive(pid));
}

async function runE2ERendererBridgePreflight(specs: string[] = []) {
  const attempt = await waitForE2ERendererBridgePreflight();
  if (!attempt.error) {
    return;
  }

  // Bug root cause: reloadSession inside the hook does not first wait for the old Electron process tree to exit, so the old target and
  // the new session contend for ContextId again. A startup failure must be handed to the worker/afterSession for full cleanup.
  throw createE2ERendererBridgePreflightError(attempt.latest, specs, attempt.error, false);
}

async function waitForE2ERendererBridgePreflight(): Promise<{
  error: unknown | null;
  latest: E2ERendererBridgePreflightResult | null;
}> {
  let latest: E2ERendererBridgePreflightResult | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await inspectE2ERendererBridgePreflight();
        return latest.ok;
      },
      {
        interval: 250,
        timeout: E2E_RENDERER_BRIDGE_PREFLIGHT_TIMEOUT_MS,
        timeoutMsg: "E2E renderer bridge preflight timed out",
      },
    );
    return { error: null, latest };
  } catch (error) {
    return { error, latest: latest as E2ERendererBridgePreflightResult | null };
  }
}

function createE2ERendererBridgePreflightError(
  lastResult: E2ERendererBridgePreflightResult | null,
  specs: string[],
  cause: unknown,
  recoveryAttempted: boolean,
): Error {
  return new Error(
    [
      "e2e-bridge-preflight infra failure",
      `reason=${lastResult?.reason ?? "unknown"}`,
      `url=${lastResult?.url ?? "unknown"}`,
      `readyState=${lastResult?.documentReadyState ?? "unknown"}`,
      `currentHandle=${lastResult?.currentHandle ?? "unknown"}`,
      `handles=${JSON.stringify(lastResult?.handles ?? [])}`,
      `candidateHandles=${JSON.stringify(lastResult?.candidateHandles ?? [])}`,
      `targets=${JSON.stringify(lastResult?.targets ?? [])}`,
      `missingBridgeMethods=${JSON.stringify(lastResult?.missingBridgeMethods ?? [])}`,
      `missingStateMethods=${JSON.stringify(lastResult?.missingStateMethods ?? [])}`,
      `recoveryAttempted=${recoveryAttempted}`,
      `specs=${JSON.stringify(specs)}`,
      `cause=${formatErrorMessage(cause)}`,
    ].join("; "),
  );
}

async function inspectE2ERendererBridgePreflight(): Promise<E2ERendererBridgePreflightResult> {
  const handles = await browser.getWindowHandles();
  const targets = await getE2EBrowserTargetInfo().catch(() => []);
  const candidates = collectE2EWebDriverPageHandleCandidates(handles, targets);
  const fallback: E2ERendererBridgePreflightResult = {
    bridgeMethods: {},
    candidateHandles: candidates.map((candidate) => candidate.handle),
    currentHandle: await browser.getWindowHandle().catch(() => null),
    documentReadyState: null,
    handle: null,
    handles,
    hasSessionBridge: false,
    missingBridgeMethods: E2E_RENDERER_BRIDGE_REQUIRED_BRIDGE_METHODS,
    missingStateMethods: E2E_RENDERER_BRIDGE_REQUIRED_STATE_METHODS,
    ok: false,
    reason:
      handles.length === 0
        ? "renderer-handle-missing"
        : candidates.length === 0
          ? "renderer-page-handle-intersection-missing"
          : "renderer-url-missing",
    stateMethods: {},
    targets,
    url: null,
  };

  let latest = fallback;
  for (const candidate of candidates) {
    const handle = candidate.handle;
    try {
      await browser.switchToWindow(handle);
      const currentHandle = await browser.getWindowHandle().catch(() => null);
      if (currentHandle !== handle) {
        latest = {
          ...fallback,
          currentHandle,
          handle,
          reason: "renderer-handle-switch-mismatch",
        };
        continue;
      }
      const result = (await browser.execute(
        (requiredBridgeMethods, requiredStateMethods) => {
          const bridge = (
            window as typeof window & {
              __zcodeSessionStoreE2E?: Record<string, unknown> & {
                getState?: () => Record<string, unknown>;
                setState?: (...args: unknown[]) => unknown;
                subscribe?: (...args: unknown[]) => unknown;
              };
            }
          ).__zcodeSessionStoreE2E;
          const bridgeMethods = Object.fromEntries(
            requiredBridgeMethods.map((method) => [method, typeof bridge?.[method] === "function"]),
          ) as Record<string, boolean>;
          const missingBridgeMethods = requiredBridgeMethods.filter(
            (method) => !bridgeMethods[method],
          );
          const state =
            typeof bridge?.getState === "function"
              ? (() => {
                  try {
                    return bridge.getState?.() ?? null;
                  } catch {
                    return null;
                  }
                })()
              : null;
          const stateMethods = Object.fromEntries(
            requiredStateMethods.map((method) => [
              method,
              Boolean(state && typeof state[method] === "function"),
            ]),
          ) as Record<string, boolean>;
          const missingStateMethods = requiredStateMethods.filter(
            (method) => !stateMethods[method],
          );
          const url = window.location.href;
          const isRendererUrl = url.includes("/renderer/index.html");
          const hasSessionBridge = Boolean(bridge);
          const ok =
            isRendererUrl &&
            hasSessionBridge &&
            missingBridgeMethods.length === 0 &&
            missingStateMethods.length === 0;
          const reason = !isRendererUrl
            ? "renderer-url-missing"
            : !hasSessionBridge
              ? "session-bridge-missing"
              : missingBridgeMethods.length > 0
                ? "session-bridge-method-missing"
                : missingStateMethods.length > 0
                  ? "session-state-method-missing"
                  : "ok";

          return {
            bridgeMethods,
            documentReadyState: document.readyState,
            hasSessionBridge,
            missingBridgeMethods,
            missingStateMethods,
            ok,
            reason,
            stateMethods,
            url,
          };
        },
        E2E_RENDERER_BRIDGE_REQUIRED_BRIDGE_METHODS,
        E2E_RENDERER_BRIDGE_REQUIRED_STATE_METHODS,
      )) as Omit<
        E2ERendererBridgePreflightResult,
        "candidateHandles" | "currentHandle" | "handle" | "handles" | "targets"
      >;
      latest = {
        ...result,
        candidateHandles: fallback.candidateHandles,
        currentHandle,
        handle,
        handles,
        targets,
      };
      if (latest.ok || latest.url?.includes("/renderer/index.html")) {
        // Fix reason: the electron service's auto-focus also reads this handle; updates are allowed only after
        // double validation against the ChromeDriver handle table and the actual renderer URL.
        (
          browser.electron as typeof browser.electron & {
            windowHandle?: string;
          }
        ).windowHandle = handle;
        return latest;
      }
    } catch (error) {
      latest = {
        ...fallback,
        handle,
        reason: `renderer-preflight-execute-failed:${formatErrorMessage(error)}`,
      };
    }
  }

  return latest;
}

async function getE2EBrowserTargetInfo(): Promise<E2EBrowserTargetInfo[]> {
  const puppeteer = await browser.getPuppeteer();
  return puppeteer.targets().map((target) => ({
    id: (target as unknown as { _targetId?: string })._targetId ?? null,
    type: target.type(),
    url: target.url(),
  }));
}

function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isProcessAliveError(error);
  }
}

function isProcessAliveError(error: unknown) {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code !== "ESRCH",
  );
}

function writeE2ECleanupWarning(message: string) {
  process.stderr.write(`[desktop-e2e-cleanup] ${message}\n`);
}

function formatErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function armE2ERunnerExitWatchdog(exitCode: number) {
  if (e2eRunnerExitWatchdog) {
    clearTimeout(e2eRunnerExitWatchdog);
  }

  // Fix reason: after Electron and the replay server are both cleaned up, the WDIO CLI can still be held by a historical
  // handle, forming orphan processes like conversation-session; a normal exit does not trigger this fallback.
  e2eRunnerExitWatchdog = setTimeout(() => {
    writeE2ECleanupWarning(
      `onComplete: forcing WDIO runner exit after ${E2E_RUNNER_FORCE_EXIT_TIMEOUT_MS}ms`,
    );
    process.exit(exitCode);
  }, E2E_RUNNER_FORCE_EXIT_TIMEOUT_MS);
  e2eRunnerExitWatchdog.unref?.();
}

function forceFinalizeE2ERunnerFromGuard() {
  writeE2ECleanupWarning(
    `finalization guard: onComplete did not start within ${E2E_RUNNER_FINALIZATION_GUARD_TIMEOUT_MS}ms`,
  );
  try {
    // Bug root cause: a historical full run silently exited 0 after 122 workers finished, and onComplete did not
    // write the summary. On guard timeout, first synchronously preserve the failure summary of the existing NDJSON, then do best-effort cleanup.
    e2eReporter.writeSummary(1);
  } catch (error) {
    writeE2ECleanupWarning(
      `finalization guard: summary recovery failed: ${formatErrorMessage(error)}`,
    );
  }
  armE2ERunnerExitWatchdog(1);

  const cleanupKeepAlive = setInterval(() => {}, 1000);
  void (async () => {
    try {
      await stopUpstreamE2EHttp();
      await stopCodingPlanTeamMock();
      await stopCodingPlanUpgradeE2EMock();
      await stopRequestSecurityFixture();
      await stopModelContextBudgetConfigE2EMock();
      await stopDynamicWorkflowConfigE2EMock();
      await stopPluginCdnZipFixture();
      await cleanupE2EElectronProcesses("finalization-guard");
      // On failure keep the diagnostic scene (same condition as onComplete-home): the guard path is itself a failure wrap-up.
      if (process.env.SPARK_E2E_KEEP_HOME_ON_FAIL === "1") {
        console.warn(`[e2e] finalization guard keeping failure home: ${E2E_HOME_DIR}`);
      } else {
        await cleanupE2EDirectory("finalization-guard-home", E2E_HOME_DIR);
      }
      await cleanupE2EDirectory("finalization-guard-cache", E2E_RUN_CACHE_DIR);
    } catch (error) {
      writeE2ECleanupWarning(
        `finalization guard: emergency cleanup failed: ${formatErrorMessage(error)}`,
      );
    } finally {
      clearInterval(cleanupKeepAlive);
      process.exit(1);
    }
  })();
}

async function resetE2EHome(specs: string[] = []) {
  await removeE2EHomeWithRetry();
  mkdirSync(E2E_HOME_DIR, { recursive: true });
  // Copy the official plugin cache first, then write each spec's fixture, avoiding overwriting plugin state the fixture wrote itself.
  await installOfficialPluginCacheTemplate({
    homeDir: E2E_HOME_DIR,
    templateHome: E2E_OFFICIAL_PLUGIN_CACHE_TEMPLATE_HOME,
  });
  seedE2EStartupState(specs);
  await seedRemoteOnboardingFixture({
    // The marketing popup would grab the focus of first-run onboarding; this suite starts from an account that has finished onboarding and verifies popup delivery independently.
    enabled:
      process.env.SPARK_E2E_REMOTE_PROFILE === "1" ||
      specs.some((spec) => spec.endsWith("ui-shell/marketing/marketing-touch-delivery.test.ts")),
    specs,
    appConfigDir: E2E_APP_CONFIG_DIR,
    userId: E2E_USER_PROFILE.id,
  });
  if (workerSpecsContain(specs, PROJECT_UPGRADE_ORDER_SPEC)) {
    await seedProjectUpgradeOrderFixture(E2E_HOME_DIR, E2E_APP_SETTINGS_FILE);
  }
  if (specs.some((spec) => spec.endsWith("sidebar-rich-content-performance.test.ts"))) {
    await seedSidebarRichContentFixture({
      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
      e2eHomeDir: E2E_HOME_DIR,
      workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
    });
  }
  if (usesProviderReadinessColdStartFixture(specs) || usesGitReviewEntryFixture(specs)) {
    // SP13 must pre-seed both a real task row and an openable
    // CLI session before Host opens tasks-index; injecting temporarily inside the test would bypass the real task/service resolution chain of the Header and status panel.
    await seedProviderReadinessHistoryFixture({
      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
      e2eHomeDir: E2E_HOME_DIR,
      workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
    });
  }
  if (usesTaskIndexRowAuthorityFixture(specs)) {
    // Bug root cause: TSL23 must create a cold-start state of "more persistent rows than session summaries" before Host opens tasks-index;
    // the spec's before hook is already too late, so it is persisted only for this case in beforeSession's isolated HOME.
    await seedTaskIndexRowAuthorityFixture({
      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
      e2eHomeDir: E2E_HOME_DIR,
      workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
    });
  }
  if (specs.some((spec) => spec.includes(TASK_TITLE_MARQUEE_SPEC))) {
    await seedTaskTitleMarqueeFixture({
      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
      e2eHomeDir: E2E_HOME_DIR,
      workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
    });
  }
  if (specs.some((spec) => spec.includes("usage-stats-app-usage.test.ts"))) {
    await seedAppUsageE2EFixture({
      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
      e2eHomeDir: E2E_HOME_DIR,
      workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
    });
  }
  seedE2EWorkerModelStreamConfig(specs);
  await seedE2EModelConfig(specs);
  seedE2EPluginCdnZipMarketplace(specs);
  seedE2EPluginMcpSkillInstalledPlugins(specs);
  seedE2EPluginMcpSkillState(specs);
  await seedE2EWorkspacePluginState(specs);
  await seedE2EBuiltinWorkspacePluginDisable(specs);
  seedE2EBuiltInSubagentModelOverrides(specs);
  seedE2ESubagentProfiles(specs);
  await seedE2EGitReviewEntryWorkspace(specs);
  seedE2EGitCommitDialogWorkspace(specs);
  if (
    specs.some((spec) => /conversation-session-history-first(?:-migration)?\.test\.ts$/.test(spec))
  ) {
    await seedSessionHistoryFirstFixture({
      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
      e2eHomeDir: E2E_HOME_DIR,
      workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
      providerId: e2eProviderPreset.providerId,
      modelId: e2eProviderPreset.model,
      thoughtLevel: readE2EThoughtLevel(),
      legacyTitleHandoff: specs.some((spec) =>
        spec.endsWith("conversation-session-history-first-migration.test.ts"),
      ),
    });
  }
  if (specs.some((spec) => spec.includes(HOOKS_LIFECYCLE_SPEC))) {
    // Bug root cause: by the time the spec's before hook runs, the app-server has already read the workspace config;
    // writing Hooks inside the test can only change the settings page, not this round's agent runtime. The case-local fixture
    // must be persisted in beforeSession's clean HOME stage, ensuring the first agent process loads it on cold start.
    await installHooksLifecycleFixture();
  }
  if (workerSpecsContain(specs, "conversation-session-stop-tool-results.test.ts")) {
    // The Hook that reproduces Stop must be persisted before the app-server first reads config; spec.before is already later than warmup.
    await installStopToolResultsFixture();
  }
  if (specs.some((spec) => spec.includes(HOOK_TRUST_SPEC))) {
    // Same as above: the workspace-level hook trust fixture must be persisted before the first agent process cold-starts,
    // otherwise the SessionStart soft gate would not take effect in the first turn (the precondition of HK05's pending banner).
    await installHookTrustFixture();
  }
  if (specs.some((spec) => spec.includes(HOOK_TRUST_WORKTREE_SPEC))) {
    // Same as above: the source-repo task's SessionStart soft gate depends on the Hook committed and the script modifications uncommitted before cold start.
    await installHookTrustWorktreeFixture();
  }
}

async function removeE2EHomeWithRetry() {
  for (let attempt = 0; attempt <= E2E_HOME_REMOVE_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await rm(E2E_HOME_DIR, {
        force: true,
        maxRetries: process.platform === "win32" ? 3 : 1,
        recursive: true,
        retryDelay: 500,
      });
      return;
    } catch (error) {
      if (!isRetryableRemoveError(error) || attempt === E2E_HOME_REMOVE_RETRY_DELAYS_MS.length) {
        throw error;
      }
      // Fix reason: Windows briefly keeps SQLite WAL/SHM file handles; first clear any leftover Electron/host as a fallback,
      // then retry with backoff, avoiding beforeSession failing to reset because the previous round's app exited slowly.
      await cleanupE2EElectronProcesses(`beforeSession-remove-home-attempt-${attempt + 1}`);
      await waitE2EDelay(E2E_HOME_REMOVE_RETRY_DELAYS_MS[attempt] ?? 0);
    }
  }
}

function isRetryableRemoveError(error: unknown) {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    ["EBUSY", "ENOTEMPTY", "EPERM"].includes(String((error as { code?: unknown }).code)),
  );
}

function seedE2EPluginCdnZipMarketplace(specs: string[] = []) {
  if (!shouldUsePluginCdnZipMarketplaceFixture(specs)) {
    return;
  }
  if (!pluginCdnZipFixtureServer) {
    throw new Error("Plugin CDN zip fixture server must start before seeding marketplace");
  }
  seedPluginCdnZipMarketplaceFixture({
    e2eHomeDir: E2E_HOME_DIR,
    server: pluginCdnZipFixtureServer,
    lastUpdated: resolvePluginCdnZipMarketplaceLastUpdated(specs),
    localCatalog: specs.some((spec) => spec.includes("agent-plugin-discovery.test.ts")),
  });
}

// Write the installed_plugins.json needed by the plugin MCP skill lifecycle spec to
// `~/.spark/cli/plugins/installed_plugins.json`; only runs when the spec matches and state != not-installed
// . Note storageRoot from the agent's view is `<home>/.spark`, while pluginStorageRoot
// is `<home>/.spark/cli/plugins`; installed_plugins.json must land under the latter to be
// read by bootstrap's `listInstalledPluginRecords(pluginStorageRoot)` (see
// `apps/spark-cli/packages/adapters/src/plugins/marketplace.ts:347`）。
function seedE2EPluginMcpSkillInstalledPlugins(specs: string[] = []) {
  const state = resolvePluginMcpSkillState(specs);
  if (!state || state === "not-installed" || state === "workspace-root") return;
  const templateName =
    state === "installed-enabled"
      ? "installed-plugins.enabled.template.json"
      : "installed-plugins.disabled.template.json";
  const fixturePath = resolve(DESKTOP_DIR, "test/e2e/fixtures/plugin-mcp-skill", templateName);
  const pluginRoot = resolve(DESKTOP_DIR, "test/e2e/fixtures/plugin-mcp-skill/e2e-plugin-mcp-ping");
  // Fix reason: Windows path backslashes spliced directly into a JSON string become illegal escapes (such as `\U`),
  // and after installed_plugins.json fails to parse the plugin install records are lost wholesale; they must be replaced with JSON string encoding.
  const template = readFileSync(fixturePath, "utf-8").replaceAll(
    '"__INSTALL_PATH__"',
    JSON.stringify(pluginRoot),
  );
  // pluginStorageRoot = <home>/.spark/cli/plugins
  const targetDir = resolve(E2E_STORAGE_ROOT, "cli/plugins");
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(resolve(targetDir, "installed_plugins.json"), template, "utf-8");
}

function shouldSeedGitCommitDialogWorkspace(specs: string[] = []) {
  return specs.some((spec) => spec.includes(GIT_COMMIT_DIALOG_UI_FLOW_SPEC));
}

function seedE2EGitCommitDialogWorkspace(specs: string[] = []) {
  if (!shouldSeedGitCommitDialogWorkspace(specs)) {
    return;
  }

  const workspacePath = resolve(E2E_HOME_DIR, "SparkProject");
  mkdirSync(resolve(workspacePath, "src"), { recursive: true });
  writeFileSync(resolve(workspacePath, "README.md"), "Git commit dialog E2E workspace\n", "utf-8");
  runGitE2ECommand(workspacePath, ["init"]);
  runGitE2ECommand(workspacePath, ["checkout", "-B", "main"]);
  runGitE2ECommand(workspacePath, ["config", "user.name", "ZCode E2E"]);
  runGitE2ECommand(workspacePath, ["config", "user.email", "zcode-e2e@example.com"]);
  runGitE2ECommand(workspacePath, ["add", "README.md"]);
  runGitE2ECommand(workspacePath, ["commit", "-m", "chore: seed git commit dialog e2e"]);
  runGitE2ECommand(workspacePath, ["branch", "e2e-target"]);

  writeFileSync(
    resolve(workspacePath, "src/staged-file.ts"),
    "export const stagedGitCommitDialogE2E = true;\n",
    "utf-8",
  );
  writeFileSync(
    resolve(workspacePath, "src/unstaged-file.ts"),
    "export const unstagedGitCommitDialogE2E = true;\n",
    "utf-8",
  );
  runGitE2ECommand(workspacePath, ["add", "src/staged-file.ts"]);
}

function runGitE2ECommand(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    env: process.env,
    stdio: "ignore",
  });
}

function seedE2EStartupState(specs: string[] = []) {
  mkdirSync(E2E_APP_CONFIG_DIR, { recursive: true });
  const useFreshConversationWorkspace = specs.some((spec) =>
    spec.includes("conversation-session-conversation-workspace.test.ts"),
  );
  const legacyDefaultProjectPath = resolve(E2E_HOME_DIR, "SparkProject");
  const agentWarmupFixture = AGENT_WARMUP_FIXTURE_SPECS.some((marker) =>
    workerSpecsContain(specs, marker),
  );
  const agentWarmupScenario = SMALL_AGENT_WARMUP_SPECS.some((marker) =>
    workerSpecsContain(specs, marker),
  )
    ? SMALL_AGENT_WARMUP_SCENARIO
    : PASSIVE_AGENT_STARTUP_SCENARIO;
  // Startup state where the default workspace and a dormant workspace coexist: the model regression gap spec and the Agent tab leftover-guest spec
  // both need to run a conversation in the legacy default workspace, then switch via the sidebar to another restored workspace.
  const defaultPlusDormantWorkspacesFixture = [
    MODEL_PROVIDER_REGRESSION_GAPS_SPEC,
    BROWSER_USE_AGENT_TAB_CLOSED_RESIDUAL_GUEST_SPEC,
  ].some((marker) => workerSpecsContain(specs, marker));
  const passiveWorkspacePaths = agentWarmupFixture
    ? seedPassiveAgentStartupWorkspaces(E2E_HOME_DIR, agentWarmupScenario.workspaceCount)
    : [];
  if (defaultPlusDormantWorkspacesFixture) {
    // The model regression gap spec needs both dormant workspace switching and the legacy default workspace
    // for the provider/replay helper to initialize; both go into the same lastWorkspaceSession, avoiding
    // the test injecting a workspace directly past the user-visible sidebar entry.
    mkdirSync(legacyDefaultProjectPath, { recursive: true });
  }
  if (!useFreshConversationWorkspace && !agentWarmupFixture) {
    // Many existing E2E cases take an already-open project as a precondition; the product's first launch has changed to conversation,
    // so the test baseline explicitly seeds a project session, avoiding mistaking an "old case's fixture" for new-user default behavior.
    mkdirSync(legacyDefaultProjectPath, { recursive: true });
  }
  const now = Date.now();
  const codingPlanTeamSpec = shouldUseCodingPlanTeamMock(specs);
  const codingPlanUpgradeE2E = isCodingPlanUpgradeE2E(specs);
  const oauthCredentialRecoverySpec = isOAuthCredentialRecoverySpec(specs);
  const jwtExpiryReauthenticationSpec = isJwtExpiryReauthenticationSpec(specs);
  const subagentLoginCatalogStaleSpec = isSubagentCodingPlanLoginCatalogStaleSpec(specs);
  const builtInSubagentModelOverridesSpec = isBuiltInSubagentModelSelectionOverridesSpec(specs);
  const providerReadinessColdStartFixture = usesProviderReadinessColdStartFixture(specs);
  const shouldUseBigmodelAuth = codingPlanTeamSpec || codingPlanUpgradeE2E;
  const authProviderId = shouldUseBigmodelAuth ? BIGMODEL_PROVIDER_ID : E2E_AUTH_PROVIDER_ID;
  writeFileSync(
    E2E_APP_SETTINGS_FILE,
    JSON.stringify(
      {
        providerFamilyDomain: shouldUseBigmodelAuth ? "bigmodel" : "zai",
        providerFamilyDomainMigrated: true,
        providerFamilyDomainUpdatedAt: now,
        ...(defaultPlusDormantWorkspacesFixture
          ? {
              recentProjects: [legacyDefaultProjectPath, ...passiveWorkspacePaths],
              lastWorkspaceSession: [legacyDefaultProjectPath, ...passiveWorkspacePaths].map(
                (workspacePath) => ({
                  kind: "local" as const,
                  workspacePath,
                  workspacePurpose: "project" as const,
                }),
              ),
              lastActiveTabIndex: 0,
            }
          : agentWarmupFixture
            ? {
                recentProjects: passiveWorkspacePaths,
                lastWorkspaceSession: passiveWorkspacePaths.map((workspacePath) => ({
                  kind: "local" as const,
                  workspacePath,
                  workspacePurpose: "project" as const,
                })),
                lastActiveTabIndex: agentWarmupScenario.activeWorkspaceIndex,
              }
            : !useFreshConversationWorkspace
              ? {
                  lastWorkspaceSession: [
                    {
                      kind: "local",
                      workspacePath: legacyDefaultProjectPath,
                      workspacePurpose: "project",
                    },
                  ],
                  lastActiveTabIndex: 0,
                }
              : {}),
        ...(shouldSeedGuideInteractionBehavior(specs)
          ? {
              // Steer-related reproductions need to enter guide mode from the current worker's initial settings;
              // editing setting.json at runtime would be overwritten by the app's startup write-back, so queue would actually still run.
              sparkInteractionBehavior: "guide",
            }
          : {}),
        // The "Subagents always run in the background" product default is on. Existing cases' replays were recorded in the old form (Agent may run in the foreground,
        // the tools section carries run_in_background); here it is turned off uniformly; the enabled form is kept for dedicated cases to cover the product default.
        ...(workerSpecsContain(specs, AGENT_ALWAYS_BACKGROUND_SPEC)
          ? {}
          : { agentAlwaysBackgroundEnabled: false }),
        providerFamilyConnectionSelections: shouldUseBigmodelAuth
          ? { bigmodel: { kind: "individual-coding-plan" } }
          : {},
        ...(upstreamCaptureProxy
          ? {
              // Fix reason: the agent subprocess only trusts the proxy config explicitly set on the settings page, and does not read
              // The standard HTTPS_PROXY in the WDIO process; capture mode must preset it here to capture real requests.
              httpProxy: upstreamCaptureProxy.proxyUrl,
              httpProxyCaCertPath: upstreamCaptureProxy.caCertPath,
              httpProxyNoProxy: DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY,
            }
          : {}),
      },
      null,
      2,
    ),
    "utf-8",
  );
  writeFileSync(
    E2E_APP_CREDENTIALS_FILE,
    JSON.stringify(
      // Reason: anonymous callback-failure cases do not need a fake JWT; the 401 expiry confirmation layer would cover the login entry under test.
      providerReadinessColdStartFixture ||
        workerSpecsContain(specs, "oauth-login-failure-cancel.test.ts")
        ? {}
        : // Bug root cause: I20 does not verify account login, yet seeds a fake Spark JWT; side requests carrying the account identity
          // would send it to the real control plane, and the resulting 401 pops up a login-expired dialog that covers the target interaction.
          // This case keeps only local Provider replay and injects no unrelated account identity.
          builtInSubagentModelOverridesSpec
          ? {}
          : subagentLoginCatalogStaleSpec
            ? {}
            : oauthCredentialRecoverySpec
              ? createCorruptOAuthCredentialSeed(authProviderId)
              : jwtExpiryReauthenticationSpec
                ? createExpiredJwtOAuthCredentialSeed(authProviderId)
                : createE2EStartupCredentialSeed({
                    specs,
                    accountMock: codingPlanTeamSpec || codingPlanUpgradeE2E,
                    remoteProfile: process.env.SPARK_E2E_REMOTE_PROFILE === "1",
                    legacyAuthToken: E2E_AUTH_TOKEN,
                    restoredOAuthCredentials: {
                      "oauth:active_provider": authProviderId,
                      // The account mock only covers the selected family; sneaking in another fake account would hit a real control plane that is not taken over.
                      [`oauth:${authProviderId}:access_token`]: shouldUseBigmodelAuth
                        ? "e2e-bigmodel-oauth-token"
                        : E2E_AUTH_TOKEN,
                      [`oauth:${authProviderId}:user_info`]: JSON.stringify(E2E_USER_PROFILE),
                      zcodejwttoken: E2E_AUTH_TOKEN,
                    },
                  }),
      null,
      2,
    ),
    "utf-8",
  );
  if (workerSpecsContain(specs, "credential-store-recovery.test.ts")) {
    // The container recovery lane can only inject corrupted bytes in the isolated HOME and must not reuse real user credentials.
    writeFileSync(E2E_APP_CREDENTIALS_FILE, '{"bot:fixture":"synthetic",', "utf8");
  }
}

function isOAuthCredentialRecoverySpec(specs: string[] = []) {
  return (
    workerSpecsContain(specs, OAUTH_CREDENTIAL_RECOVERY_SPEC) ||
    workerSpecsContain(specs, "credential-store-recovery.test.ts")
  );
}

function isJwtExpiryReauthenticationSpec(specs: string[] = []) {
  return workerSpecsContain(specs, JWT_EXPIRY_REAUTHENTICATION_SPEC);
}

function isSubagentCodingPlanLoginCatalogStaleSpec(specs: string[] = []) {
  return workerSpecsContain(specs, SUBAGENT_CODING_PLAN_LOGIN_CATALOG_STALE_SPEC);
}

function usesProviderReadinessColdStartFixture(specs: string[] = []) {
  return (
    workerSpecsContain(specs, PROVIDER_READINESS_AGENT_STARTUP_SPEC) ||
    workerSpecsContain(specs, WINDOWS_AGENT_METRIC_PROBE_ABSENCE_SPEC)
  );
}

function usesContextWindowColdResumeFixture(specs: string[] = []) {
  return workerSpecsContain(specs, CONTEXT_WINDOW_COLD_RESUME_SPEC);
}

function usesTaskIndexRowAuthorityFixture(specs: string[] = []) {
  return workerSpecsContain(specs, TASK_INDEX_ROW_AUTHORITY_SPEC);
}

function usesGitReviewEntryFixture(specs: string[] = []) {
  return workerSpecsContain(specs, GIT_REVIEW_ENTRY_SPEC);
}

async function seedE2EGitReviewEntryWorkspace(specs: string[] = []) {
  if (!usesGitReviewEntryFixture(specs)) return;

  const workspacePath = resolve(E2E_HOME_DIR, "SparkProject");
  const caseRoot = resolve(workspacePath, ".zcode-e2e/conversation-session-git-review-entry");
  await mkdir(caseRoot, { recursive: true });
  await runGitReviewEntryCommand(workspacePath, ["init"]);
  await runGitReviewEntryCommand(workspacePath, ["checkout", "-B", "main"]);
  await writeFile(
    resolve(caseRoot, "status-panel-review.txt"),
    "status panel Git review e2e fixture\n",
    "utf8",
  );
}

async function runGitReviewEntryCommand(cwd: string, args: string[]) {
  await execFileAsync(process.env.SPARK_GIT_BINARY?.trim() || "git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
}

function createCorruptOAuthCredentialSeed(authProviderId: string): Record<string, string> {
  const corruptEncryptedValue = "enc:v1:bad.bad.bad";
  const corruptTokenProvider = process.env.SPARK_E2E_CORRUPT_OAUTH_TOKEN_PROVIDER;
  if (corruptTokenProvider === BIGMODEL_PROVIDER_ID || corruptTokenProvider === ZAI_PROVIDER_ID) {
    // A corrupted business token once bypassed the decrypt cleanup of startup recovery; only a healthy shared JWT and profile isolate this path.
    return {
      "oauth:active_provider": corruptTokenProvider,
      [`oauth:${corruptTokenProvider}:access_token`]: corruptEncryptedValue,
      [`oauth:${corruptTokenProvider}:refresh_token`]: "stale-refresh-token",
      [`oauth:${corruptTokenProvider}:user_info`]: JSON.stringify(
        corruptTokenProvider === ZAI_PROVIDER_ID
          ? { user_id: "e2e-user", name: "Fixture User" }
          : { id: "e2e-user", username: "Fixture User", displayName: "Fixture User" },
      ),
      zcodejwttoken: "e2e-valid-opaque-jwt",
      "bot:e2e:credential": "e2e-independent-bot-token",
    };
  }
  return {
    // Bugfix: this spec needs a cold start that reproduces the online state of "ciphertext exists but the current machine cannot decrypt it";
    // corrupting only the active provider is enough to trigger OAuth session cleanup and verify the user still sees the login entry.
    "oauth:active_provider": corruptEncryptedValue,
    [`oauth:${authProviderId}:access_token`]: "stale-access-token",
    [`oauth:${authProviderId}:refresh_token`]: "stale-refresh-token",
    [`oauth:${authProviderId}:user_info`]: JSON.stringify(E2E_USER_PROFILE),
    [`oauth:${BIGMODEL_PROVIDER_ID}:access_token`]: "stale-bigmodel-access-token",
    [`oauth:${BIGMODEL_PROVIDER_ID}:refresh_token`]: "stale-bigmodel-refresh-token",
    [`oauth:${BIGMODEL_PROVIDER_ID}:user_info`]: JSON.stringify(E2E_USER_PROFILE),
    zcodejwttoken: "stale-zcode-jwt-token",
    "bot:e2e:credential": "e2e-independent-bot-token",
  };
}

function createExpiredJwtOAuthCredentialSeed(authProviderId: string): Record<string, string> {
  return {
    "oauth:active_provider": authProviderId,
    [`oauth:${authProviderId}:access_token`]: "expired-session-access-token",
    [`oauth:${authProviderId}:refresh_token`]: "expired-session-refresh-token",
    [`oauth:${authProviderId}:user_info`]: JSON.stringify(E2E_USER_PROFILE),
    // Bug regression fixture: exp=1 is clearly earlier than any test run time; the client only parses exp,
    // and does not verify the signature of this local test JWT.
    zcodejwttoken: "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJleHAiOjF9.e2e",
  };
}

function isCodingPlanUpgradeE2E(specs: string[] = []) {
  return resolveCodingPlanUpgradeMockScenario(specs) !== null;
}

function shouldSeedGuideInteractionBehavior(specs: string[] = []) {
  return specs.some(
    (arg) =>
      arg.includes("conversation-session-running-guide-steer.test.ts") ||
      arg.includes("conversation-session-background-guide-steer.test.ts"),
  );
}

// Spec name -> seed state mapping for the plugin MCP skill lifecycle specs.
// State A writes no plugin record; state B installs and enables; state C installs but disables via
// `config.json#plugins.enabledPlugins[id] = false`. Read order:
// the SPARK_E2E_PLUGIN_MCP_SKILL_STATE environment variable > spec file name convention.
const PLUGIN_MCP_SKILL_SPEC_PATTERN =
  /conversation-session-plugin-mcp-skill-(not-installed|installed-enabled|installed-disabled|workspace-enabled|workspace-disabled|workspace-inherited|workspace-isolation|workspace-root|workspace-freeze)\.test\.ts/u;
const PLUGIN_MCP_SKILL_STATES = new Set([
  "not-installed",
  "installed-enabled",
  "installed-disabled",
  "workspace-enabled",
  "workspace-disabled",
  "workspace-inherited",
  "workspace-isolation",
  "workspace-root",
  "workspace-freeze",
]);

function resolvePluginMcpSkillState(
  specs: string[] = [],
):
  | "not-installed"
  | "installed-enabled"
  | "installed-disabled"
  | "workspace-enabled"
  | "workspace-disabled"
  | "workspace-inherited"
  | "workspace-isolation"
  | "workspace-root"
  | "workspace-freeze"
  | null {
  const envState = process.env.SPARK_E2E_PLUGIN_MCP_SKILL_STATE?.trim();
  if (envState && PLUGIN_MCP_SKILL_STATES.has(envState)) {
    return envState as Exclude<ReturnType<typeof resolvePluginMcpSkillState>, null>;
  }
  for (const arg of specs) {
    // The live skill directory case shares the same precondition as WPL-008: the plugin is installed, with user and workspace config both enabled.
    if (
      arg.includes("conversation-session-plugin-resident-freeze-cold-resume.test.ts") ||
      arg.includes("conversation-session-plugin-skill-live-catalog.test.ts")
    ) {
      return "workspace-freeze";
    }
    const match = arg.match(PLUGIN_MCP_SKILL_SPEC_PATTERN);
    if (match && match[1]) {
      return match[1] as
        | "not-installed"
        | "installed-enabled"
        | "installed-disabled"
        | "workspace-enabled"
        | "workspace-disabled"
        | "workspace-inherited"
        | "workspace-isolation"
        | "workspace-root"
        | "workspace-freeze";
    }
  }
  return null;
}

// State A needs no files written; only B/C lay down the fixture.
// This section must be called after `seedUpstreamE2EModelConfig`, because it needs to patch
// the `~/.spark/cli/config.json` we just wrote, setting `plugins.enabledPlugins[id]`
// to false to express "installed but disabled".
function seedE2EPluginMcpSkillState(specs: string[] = []) {
  const state = resolvePluginMcpSkillState(specs);
  if (!state || state === "not-installed" || state.startsWith("workspace-")) return;
  const configPath = resolve(E2E_CLI_CONFIG_DIR, "config.json");
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(readFileSync(configPath, "utf-8")) as Record<string, unknown>;
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      (error as { code?: string }).code !== "ENOENT"
    ) {
      throw error;
    }
  }

  const plugins = (config.plugins as Record<string, unknown> | undefined) ?? {};
  const enabledPlugins = (plugins.enabledPlugins as Record<string, boolean> | undefined) ?? {};
  const pluginId = "e2e-plugin-mcp-ping@e2e-fixture";
  // Bugfix: an installed plugin has defaultEnabled=false when the candidate is constructed (see
  // apps/spark-cli/packages/adapters/src/plugins/index.ts:resolveCandidates）；
  // resolveEnabled judges with `config.enabledPlugins[id] ?? defaultEnabled`,
  // so the enabled state must be written as true explicitly, not merely "delete the field".
  if (state === "installed-disabled") {
    enabledPlugins[pluginId] = false;
  } else {
    enabledPlugins[pluginId] = true;
  }
  plugins.enabledPlugins = enabledPlugins;
  config.plugins = plugins;
  writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
}

// Provider Registry no longer writes CLI config; plugin fixtures must explicitly create their own config and cannot depend on a model-initialization side effect.
async function readOptionalE2ECliConfig(path: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw error;
  }
}

async function seedE2EWorkspacePluginState(specs: string[] = []) {
  const state = resolvePluginMcpSkillState(specs);
  if (!state?.startsWith("workspace-")) return;

  const workspacePath = resolve(E2E_HOME_DIR, "SparkProject");
  const userConfigPath = resolve(E2E_CLI_CONFIG_DIR, "config.json");
  const workspaceConfigPath = resolve(workspacePath, ".spark", "config.json");
  const pluginId = "e2e-plugin-mcp-ping@e2e-fixture";
  const pluginRoot = resolve(DESKTOP_DIR, "test/e2e/fixtures/plugin-mcp-skill/e2e-plugin-mcp-ping");
  await mkdir(resolve(workspacePath, ".spark"), { recursive: true });
  const userConfig = await readOptionalE2ECliConfig(userConfigPath);
  const userPlugins = (userConfig.plugins as Record<string, unknown> | undefined) ?? {};
  const userEnabledPlugins =
    (userPlugins.enabledPlugins as Record<string, boolean> | undefined) ?? {};
  const userOptions =
    (userPlugins.options as Record<string, Record<string, unknown>> | undefined) ?? {};
  userEnabledPlugins[pluginId] = state !== "workspace-isolation";
  userOptions[pluginId] = {
    label: "user-label",
    secret: "E2E_USER_PLUGIN_SECRET",
  };
  userPlugins.enabledPlugins = userEnabledPlugins;
  userPlugins.options = userOptions;
  userConfig.plugins = userPlugins;
  await mkdir(E2E_CLI_CONFIG_DIR, { recursive: true });
  await writeFile(userConfigPath, JSON.stringify(userConfig, null, 2), "utf-8");

  const workspaceEnabledPlugins =
    state === "workspace-inherited"
      ? {}
      : {
          [pluginId]:
            state === "workspace-enabled" ||
            state === "workspace-isolation" ||
            state === "workspace-root" ||
            state === "workspace-freeze",
        };
  const workspaceDirs = state === "workspace-root" ? [pluginRoot] : undefined;
  await writeFile(
    workspaceConfigPath,
    JSON.stringify(
      {
        plugins: {
          ...(workspaceDirs ? { dirs: workspaceDirs } : {}),
          enabledPlugins: workspaceEnabledPlugins,
          options: {
            [pluginId]: {
              label: "workspace-label",
              secret: "E2E_WORKSPACE_PLUGIN_SECRET",
            },
          },
        },
      },
      null,
      2,
    ),
    "utf-8",
  );

  if (state === "workspace-isolation") {
    await mkdir(resolve(E2E_HOME_DIR, "WorkspaceB"), { recursive: true });
  }
}

async function seedE2EBuiltinWorkspacePluginDisable(specs: string[] = []) {
  if (
    !specs.some((spec) =>
      spec.includes("conversation-session-plugin-builtin-workspace-disable.test.ts"),
    )
  ) {
    return;
  }

  const pluginId = "skill-creator@zcode-plugins-official";
  const workspaceA = resolve(E2E_HOME_DIR, "SparkProject");
  const workspaceB = resolve(E2E_HOME_DIR, "WorkspaceB");
  const userConfig = await readOptionalE2ECliConfig(E2E_CLI_CONFIG_FILE);
  const userPlugins = (userConfig.plugins as Record<string, unknown> | undefined) ?? {};
  const enabledPlugins = (userPlugins.enabledPlugins as Record<string, boolean> | undefined) ?? {};
  const options =
    (userPlugins.options as Record<string, Record<string, unknown>> | undefined) ?? {};
  enabledPlugins[pluginId] = true;
  options[pluginId] = { e2e: "preserve-user-option" };
  userPlugins.enabledPlugins = enabledPlugins;
  userPlugins.options = options;
  userConfig.plugins = userPlugins;
  await mkdir(E2E_CLI_CONFIG_DIR, { recursive: true });
  await writeFile(E2E_CLI_CONFIG_FILE, `${JSON.stringify(userConfig, null, 2)}\n`, "utf-8");

  await mkdir(resolve(workspaceA, ".spark"), { recursive: true });
  await mkdir(workspaceB, { recursive: true });
  await writeFile(
    resolve(workspaceA, ".spark", "config.json"),
    `${JSON.stringify(
      {
        plugins: {
          enabledPlugins: {
            [pluginId]: false,
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf-8",
  );

  const pluginDataDir = resolve(E2E_CLI_CONFIG_DIR, "plugins", "data", pluginId);
  await mkdir(pluginDataDir, { recursive: true });
  await writeFile(
    resolve(pluginDataDir, "state.json"),
    `${JSON.stringify({ marker: "preserve-user-data" }, null, 2)}\n`,
    "utf-8",
  );
}

async function seedE2EModelConfig(specs: string[] = []) {
  if (usesContextWindowColdResumeFixture(specs)) {
    await seedContextWindowColdResumeModelConfig();
    return;
  }
  await seedUpstreamE2EModelConfig(specs);
  await seedModelOutputTokenProviders(specs);
}

interface ModelOutputTokenProviderSeed {
  apiFormat?: "openai-chat-completions" | "openai-responses";
  id: string;
  kind?: "openai" | "openai-compatible";
  models: Array<{
    contextWindow: number;
    id: string;
    limitOutput?: number;
    maxOutputTokens?: number;
  }>;
  name: string;
  supportedFormat?: "openai" | "responses";
}

function seedE2EWorkerModelStreamConfig(specs: string[] = []) {
  const modelStreamIdleTimeoutMs = resolveE2EWorkerModelStreamIdleTimeoutMs(specs);
  if (modelStreamIdleTimeoutMs === undefined) return;
  mkdirSync(E2E_CLI_CONFIG_DIR, { recursive: true });
  writeFileSync(
    E2E_CLI_CONFIG_FILE,
    JSON.stringify({ modelStream: { idleTimeoutMs: modelStreamIdleTimeoutMs } }, null, 2),
    "utf-8",
  );
}

async function seedModelOutputTokenProviders(specs: string[] = []) {
  const providerSeeds: ModelOutputTokenProviderSeed[] = [];
  if (specs.some((spec) => spec.includes(MODEL_OUTPUT_TOKEN_BUDGET_SPEC))) {
    providerSeeds.push({
      id: "output-token-budget-e2e",
      models: [
        { contextWindow: 128_000, id: "otb-default" },
        { contextWindow: 128_000, id: "otb-16k", limitOutput: 16_000 },
        { contextWindow: 128_000, id: "otb-64k", maxOutputTokens: 64_000 },
        { contextWindow: 128_000, id: "otb-runtime-refresh" },
      ],
      name: "Output Token Budget E2E",
    });
  }
  if (specs.some((spec) => spec.includes(MODEL_OUTPUT_TOKEN_PREFLIGHT_SPEC))) {
    providerSeeds.push({
      id: "output-token-preflight-e2e",
      models: [
        {
          contextWindow: 128_000,
          id: "otb-preflight-64k",
          limitOutput: 64_000,
        },
        {
          contextWindow: 64_000,
          id: "otb-preflight-smoke-64k-48k",
          limitOutput: 48_000,
        },
        {
          contextWindow: 200_000,
          id: "otb-preflight-smoke-200k-128k",
          limitOutput: 128_000,
        },
      ],
      name: "Output Token Preflight E2E",
    });
  }
  if (specs.some((spec) => spec.includes(OUTPUT_LIMIT_CONTINUE_MARKDOWN_PROTOCOLS_SPEC))) {
    providerSeeds.push(
      {
        id: "otc-protocol-chat",
        models: [{ contextWindow: 128_000, id: "otc-protocol-chat" }],
        name: "OTC Chat Completions E2E",
      },
      {
        apiFormat: "openai-responses",
        id: "otc-protocol-responses",
        kind: "openai",
        models: [{ contextWindow: 128_000, id: "otc-protocol-responses" }],
        name: "OTC Responses API E2E",
        supportedFormat: "responses",
      },
    );
  }
  if (providerSeeds.length === 0) {
    return;
  }

  const apiKey =
    upstreamE2EHttpMode === "replay"
      ? E2E_PROVIDER_REPLAY_API_KEY
      : (process.env.E2E_PROVIDER_API_KEY?.trim() ?? "");
  if (!apiKey || apiKey === "xxx") {
    throw new Error("Output-token E2E 缺少可用 provider API Key");
  }
  const appProviders = providerSeeds.map(
    (provider): PersonalProviderConfigSeed => ({
      // OTC11 explicitly verifies both protocols; the Responses seed must not be overwritten back to Chat Completions.
      apiFormat: provider.apiFormat ?? "openai-chat-completions",
      apiKey,
      baseURL: upstreamE2EBaseUrl,
      enabled: true,
      id: provider.id,
      label: provider.name,
      models: provider.models.map((model) => ({
        contextWindow: model.contextWindow,
        id: model.id,
        ...(model.maxOutputTokens === undefined && model.limitOutput === undefined
          ? {}
          : { maxOutputTokens: model.maxOutputTokens ?? model.limitOutput }),
      })),
    }),
  );
  for (const provider of appProviders) {
    await seedPersonalProviderConfig(E2E_APP_PROVIDER_CONFIG_FILE, provider);
  }
}

async function seedContextWindowColdResumeModelConfig() {
  const apiKey =
    upstreamE2EHttpMode === "replay"
      ? E2E_PROVIDER_REPLAY_API_KEY
      : (process.env.E2E_PROVIDER_API_KEY?.trim() ?? "");
  if (!apiKey || apiKey === "xxx") {
    throw new Error("context-window cold-resume 缺少可用 provider API Key");
  }
  const provider: PersonalProviderConfigSeed = {
    id: CONTEXT_WINDOW_COLD_RESUME_PROVIDER_ID,
    label: CONTEXT_WINDOW_COLD_RESUME_PROVIDER_NAME,
    baseURL: upstreamE2EBaseUrl,
    apiFormat: "openai-chat-completions",
    apiKey,
    enabled: true,
    models: [
      {
        id: CONTEXT_WINDOW_COLD_RESUME_MODEL_ID,
        contextWindow: CONTEXT_WINDOW_COLD_RESUME_MAX_TOKENS,
        maxOutputTokens: CONTEXT_WINDOW_COLD_RESUME_MAX_OUTPUT_TOKENS,
      },
    ],
  };
  await seedPersonalProviderConfig(E2E_APP_PROVIDER_CONFIG_FILE, provider);
  mkdirSync(E2E_APP_CONFIG_DIR, { recursive: true });
  await seedPersonalDefaultModelSelection(E2E_APP_PROVIDER_CONFIG_FILE, {
    providerId: CONTEXT_WINDOW_COLD_RESUME_PROVIDER_ID,
    modelId: CONTEXT_WINDOW_COLD_RESUME_MODEL_ID,
  });
}

function isSubagentProviderRegistryColdStartSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(SUBAGENT_PROVIDER_REGISTRY_COLD_START_SPEC));
}

function isBuiltInSubagentModelSelectionOverridesSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(BUILT_IN_SUBAGENT_MODEL_OVERRIDES_SPEC));
}

function isSettingsSubagentCreateEditPersistenceSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(SETTINGS_SUBAGENT_CREATE_EDIT_PERSISTENCE_SPEC));
}

function isSubagentRuntimeCatalogReasoningSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(SUBAGENT_RUNTIME_CATALOG_REASONING_SPEC));
}

function isOffPeakSubagentModelInheritanceSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(OFFPEAK_SUBAGENT_MODEL_INHERITANCE_SPEC));
}

function isOffPeakInvalidTicketSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(OFFPEAK_INVALID_TICKET_SPEC));
}

function isModelProviderPlanSurfaceSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(MODEL_PROVIDER_PLAN_SURFACE_SPEC));
}

function isToolErrorSurfaceSpec(specs: string[] = []) {
  return specs.some((spec) => spec.includes(TOOL_ERROR_SURFACE_SPEC));
}

function seedE2EBuiltInSubagentModelOverrides(specs: string[] = []) {
  const builtInModelSelectionOverridesSpec = isBuiltInSubagentModelSelectionOverridesSpec(specs);
  const runtimeCatalogSpec = isSubagentRuntimeCatalogReasoningSpec(specs);
  const offPeakSubagentModelInheritanceSpec = isOffPeakSubagentModelInheritanceSpec(specs);
  if (
    !builtInModelSelectionOverridesSpec &&
    !runtimeCatalogSpec &&
    !offPeakSubagentModelInheritanceSpec
  ) {
    return;
  }

  // Bug root cause: browser.reloadSession() triggers beforeSession again. If this were rewritten unconditionally,
  // the structured selection the test just saved via the settings page would be overwritten by the initial fixture before cold start,
  // so "cold recovery" would actually still verify the seed rather than the user's persisted result. Only persist when the initial HOME is empty.
  if (existsSync(E2E_AGENTS_STATE_FILE)) {
    return;
  }

  const overrideSelection = runtimeCatalogSpec
    ? {
        providerId: SUBAGENT_RUNTIME_CATALOG_PROVIDER_ID,
        modelId: SUBAGENT_RUNTIME_CATALOG_MODEL,
      }
    : {
        providerId: E2E_PROVIDER_ALTERNATE_PROVIDER_ID,
        modelId: E2E_PROVIDER_SECONDARY_MODEL,
      };
  const initialGeneralPurposeSelection =
    runtimeCatalogSpec || offPeakSubagentModelInheritanceSpec
      ? overrideSelection
      : {
          providerId: e2eProviderPreset.providerId,
          modelId: e2eProviderPreset.model,
        };
  mkdirSync(E2E_APP_CONFIG_DIR, { recursive: true });
  writeFileSync(
    E2E_AGENTS_STATE_FILE,
    JSON.stringify(
      {
        builtInModelSelectionOverrides: {
          Explore: {
            ...overrideSelection,
            ...(builtInModelSelectionOverridesSpec || runtimeCatalogSpec
              ? { options: { reasoningLevel: "invalid-e2e" } }
              : {}),
          },
          "general-purpose": {
            ...initialGeneralPurposeSelection,
            ...(runtimeCatalogSpec ? { options: { reasoningLevel: "high" } } : {}),
          },
        },
        disabledAgentIds: [],
      },
      null,
      2,
    ),
    "utf-8",
  );
}

function seedE2ESubagentProfiles(specs: string[] = []) {
  if (
    specs.some((spec) =>
      /(?:conversation-session-subagent-cross-host|settings-subagent-create-edit-persistence|plugin-subagent-override-cold)\.test\.ts$/.test(
        spec,
      ),
    )
  ) {
    // The built-in document plugin no longer provides subagents (visual-judge has been removed); plugin subagent override/clear-override scenarios
    // uniformly use their own inherited-model fixture plugin.
    const pluginDir = resolve(E2E_STORAGE_ROOT, "cli/plugins");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      resolve(pluginDir, "installed_plugins.json"),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: "e2e-subagent-refresh@e2e-fixture",
            name: "e2e-subagent-refresh",
            marketplace: "e2e-fixture",
            version: "1.0.0",
            installPath: resolve(DESKTOP_DIR, "test/e2e/fixtures/subagent-refresh-plugin"),
            installedAt: "2026-09-18T00:00:00.000Z",
            updatedAt: "2026-09-18T00:00:00.000Z",
            scope: "user",
          },
        ],
      }),
    );
    const config = existsSync(E2E_CLI_CONFIG_FILE)
      ? JSON.parse(readFileSync(E2E_CLI_CONFIG_FILE, "utf8"))
      : {};
    config.plugins = {
      ...config.plugins,
      enabledPlugins: {
        ...config.plugins?.enabledPlugins,
        "e2e-subagent-refresh@e2e-fixture": true,
      },
    };
    writeFileSync(E2E_CLI_CONFIG_FILE, JSON.stringify(config));
  }
  const profileEntries: Array<{ content: string; name: string }> = [];

  if (isBuiltInSubagentModelSelectionOverridesSpec(specs)) {
    profileEntries.push({
      name: SUBAGENT_REASONING_AGENT_NAME,
      content: `---
name: ${SUBAGENT_REASONING_AGENT_NAME}
description: E2E custom subagent for reasoning effort persistence coverage.
model: custom:${E2E_PROVIDER_ALTERNATE_PROVIDER_ID}:${E2E_PROVIDER_SECONDARY_MODEL}
thoughtLevel: invalid-e2e
tools: Read
maxTurns: 1
---
You are the E2E reasoning reviewer. Reply only with the requested marker.
`,
    });
  }

  if (isSubagentRuntimeCatalogReasoningSpec(specs)) {
    profileEntries.push({
      name: SUBAGENT_RUNTIME_CATALOG_AGENT_NAME,
      content: `---
name: ${SUBAGENT_RUNTIME_CATALOG_AGENT_NAME}
description: E2E custom subagent for runtime reasoning catalog coverage.
model: custom:${SUBAGENT_RUNTIME_CATALOG_PROVIDER_ID}:${SUBAGENT_RUNTIME_CATALOG_MODEL}
thoughtLevel: invalid-e2e
tools: Read
maxTurns: 1
---
You are the E2E Claude catalog reviewer. Reply only with the requested marker.
`,
    });
  }

  if (isSubagentProviderRegistryColdStartSpec(specs)) {
    profileEntries.push({
      name: SUBAGENT_PROVIDER_REGISTRY_AGENT_NAME,
      content: `---
name: ${SUBAGENT_PROVIDER_REGISTRY_AGENT_NAME}
description: E2E subagent bound to an alternate provider for cold-start registry sync reproduction.
model: custom:${E2E_PROVIDER_ALTERNATE_PROVIDER_ID}:${E2E_PROVIDER_SECONDARY_MODEL}
thoughtLevel: high
tools: Read
maxTurns: 1
---
You are the E2E provider registry reviewer. Reply only with the requested marker.
`,
    });
  }

  if (isOffPeakSubagentModelInheritanceSpec(specs)) {
    profileEntries.push(
      {
        name: "Code Search",
        content: `---
name: Code Search
description: E2E custom foreground subagent with an explicit alternate provider model.
model: custom:${E2E_PROVIDER_ALTERNATE_PROVIDER_ID}:${E2E_PROVIDER_SECONDARY_MODEL}
tools: Read
maxTurns: 1
---
You are the E2E Code Search reviewer. Reply only with the requested marker.
`,
      },
      {
        name: "E2E OffPeak Inherit Reviewer",
        content: `---
name: E2E OffPeak Inherit Reviewer
description: E2E custom foreground subagent that normally inherits the session model.
tools: Read
maxTurns: 1
---
You are the E2E inherited-model reviewer. Reply only with the requested marker.
`,
      },
      {
        name: "E2E OffPeak Background Reviewer",
        content: `---
name: E2E OffPeak Background Reviewer
description: E2E custom profile configured to run in the background.
model: custom:${E2E_PROVIDER_ALTERNATE_PROVIDER_ID}:${E2E_PROVIDER_SECONDARY_MODEL}
tools: Read
background: true
maxTurns: 1
---
This E2E profile must be rejected before any provider request during an idle-plan turn.
`,
      },
    );
  }

  if (isToolErrorSurfaceSpec(specs)) {
    profileEntries.push(
      {
        name: TOOL_ERROR_SURFACE_STALE_AGENT_NAME,
        content: `---
name: ${TOOL_ERROR_SURFACE_STALE_AGENT_NAME}
description: E2E subagent intentionally bound to a stale provider/model for tool error surface coverage.
model: custom:e2e-stale-provider:e2e-stale-model
tools: Read
maxTurns: 1
---
You are the stale E2E reviewer. This profile should fail before any child model request.
`,
      },
      {
        name: TOOL_ERROR_SURFACE_HEALTHY_AGENT_NAME,
        content: `---
name: ${TOOL_ERROR_SURFACE_HEALTHY_AGENT_NAME}
description: E2E subagent used as the healthy sibling when another Agent tool fails.
tools: Read
maxTurns: 1
---
You are the healthy E2E reviewer. Reply only with the requested marker.
`,
      },
    );
  }

  if (specs.some((spec) => spec.includes(SUBAGENT_TEAM_SCOPE_SPEC))) {
    profileEntries.push({
      name: "e2e-team-scope-reviewer",
      content: `---
name: e2e-team-scope-reviewer
description: E2E custom subagent bound to a Team connection without organization/project scope.
model: custom:team-plan:e2e-missing-scope:team-model
tools: Read
maxTurns: 1
---
This child must fail before sending a provider request when the Team scope is unavailable.
`,
    });
  }

  if (profileEntries.length === 0) {
    return;
  }

  for (const agentsDir of [E2E_USER_AGENTS_DIR, E2E_CLI_AGENTS_DIR]) {
    // Fix reason: the CLI runtime loads user subagent profiles from storageRoot/agents,
    // while the settings page/history paths once used .spark/cli/agents. Dual writes apply only to this reproduction spec,
    // avoiding path differences leaving the case stuck at agent type not found rather than a missing provider registry.
    mkdirSync(agentsDir, { recursive: true });
    for (const profile of profileEntries) {
      const profilePath = resolve(agentsDir, `${profile.name}.md`);
      // Same as agents-state: reloadSession must not overwrite the current Markdown already saved on the settings page.
      if (!existsSync(profilePath)) {
        writeFileSync(profilePath, profile.content, "utf-8");
      }
    }
  }
}

async function seedUpstreamE2EModelConfig(specs: string[] = []) {
  if (isOAuthCredentialRecoverySpec(specs) || usesProviderReadinessColdStartFixture(specs)) {
    // Bugfix: the OAuth credential recovery and provider-readiness cold-start fixtures must keep
    // no usable local model config, avoiding the default upstream replay provider bypassing the login/execution gates.
    return;
  }

  const apiKey =
    upstreamE2EHttpMode === "replay"
      ? E2E_PROVIDER_REPLAY_API_KEY
      : (process.env.E2E_PROVIDER_API_KEY?.trim() ?? "");
  if (!apiKey || apiKey === "xxx") {
    return;
  }

  // Fix reason: fixed e2e replays real captured fixtures by default, and only capture mode reaches the online
  // upstream; baseURL must be written into config following the current HTTP mode before each session reset.
  const anthropicBaseURL = buildUpstreamE2EAnthropicBaseUrl();
  const modelProviderListFilteringSpec = specs.some((spec) =>
    spec.includes("conversation-session-model-provider-list-filtering.test.ts"),
  );
  const builtInSubagentModelOverridesSpec = isBuiltInSubagentModelSelectionOverridesSpec(specs);
  const settingsSubagentCreateEditPersistenceSpec =
    isSettingsSubagentCreateEditPersistenceSpec(specs);
  const exposeSubagentReasoningMetadata =
    // Model config isolation and Edit/Fork inheritance check request parameters directly; an empty mapping would swallow the selected tier.
    specs.some((spec) =>
      /conversation-session-(model-config|model-switch-tool-edit-fork|model-switch-compact|model-switch-auto-compact|goal-session-model|new-session-inherits-model|draft-model-switch-first-send|model-provider-session-isolation|upstream-workspace-smoke|model-switch-edit-fork|model-switch-queue|same-model-provider-identity)\.test\.ts$/.test(
        spec,
      ),
    ) ||
    // The SHR regression checks the child's real wire parameters; giving only the menu high/max while setting the map to {}
    // would drop the selected tier from the request, making the config-update case falsely report lost parameters in the first round.
    specs.some((spec) =>
      /conversation-session-subagent-(runtime-refresh|catalog-refresh|profile-fields|context-boundaries|multi-workspace|cross-host)\.test\.ts$/.test(
        spec,
      ),
    ) ||
    // The thinking-isolation lane needs to verify the real wire; an empty Map would leave the parameter absent, so session isolation could not be verified.
    specs.some((spec) =>
      /conversation-session-(thought-level-session-isolation|readstate-model-isolation|v4-goal)\.test\.ts$/.test(
        spec,
      ),
    ) ||
    builtInSubagentModelOverridesSpec ||
    settingsSubagentCreateEditPersistenceSpec ||
    specs.some((spec) => spec.includes("plugin-subagent-override-cold.test.ts")) ||
    isSubagentCodingPlanLoginCatalogStaleSpec(specs);
  const subagentRuntimeCatalogReasoningSpec = isSubagentRuntimeCatalogReasoningSpec(specs);
  // Reason: the pending directory once used 240/80 uniformly, making ordinary continued sends insert an unrelated Compact,
  // and changing test semantics after promotion moved the files. Only explicit auto-compaction scenarios use the small window.
  const autoCompactSpec = specs.some((spec) =>
    /conversation-session-(compact-auto|compact-auto-actions|goal-run-cases|model-switch-auto-compact|subagent-runtime-refresh)\.test\.ts$/.test(
      spec,
    ),
  );
  const contextWindow = upstreamE2EContextWindowOverride ?? (autoCompactSpec ? 240 : 128000);
  const maxOutputTokens = upstreamE2EMaxOutputTokensOverride ?? (autoCompactSpec ? 80 : undefined);
  // The menu only sets the next-send intent; App and Agent use the same window, no longer faking 1 token to trigger the old guard.
  const appContextWindow = contextWindow;
  const appMaxOutputTokens = maxOutputTokens;
  mkdirSync(E2E_APP_CONFIG_DIR, { recursive: true });
  // The toolbar case actually selects high/max; declaring only disabled would fail before reaching the interaction assertions.
  const composerToolbarSpec = specs.some((spec) =>
    spec.includes("conversation-session-v4-composer-toolbar.test.ts"),
  );
  // The generic fixture carries a full Option Spec; the SSH target does not depend on the local E2E Built-in completion.
  // Registry treats the last item as the highest tier; the old fixture put the default first, so alternate's max was overridden by high.
  const reasoning = (): PersonalProviderConfigSeed["models"][number]["reasoningLevel"] => ({
    values: specs.some((spec) => spec.endsWith("conversation-session-v4-goal.test.ts"))
      ? ["high", "low", "max"]
      : // The default env's preparation step selects high; declaring only disabled would fail before entering the flow under test.
        e2eProviderPresetName === "env" ||
          e2eProviderPresetName === "stagingmodel" ||
          composerToolbarSpec
        ? builtInSubagentModelOverridesSpec
          ? ["off", "low", "high", "max"]
          : ["high", "max"]
        : ["disabled"],
    // Only dedicated wire cases inject thinking parameters; ordinary replay response pacing is controlled by the fixture.
    map: exposeSubagentReasoningMetadata
      ? '{"thinking":{"type":"enabled","budget_tokens":1024},"output_config":{"effort":reasoningLevel}}'
      : "{}",
  });
  const model = (
    id: string,
    visibility?: "visible" | "hidden",
  ): PersonalProviderConfigSeed["models"][number] => ({
    id,
    contextWindow: appContextWindow,
    // Image layout and Stop wrap-up cases must check the real image wire content, restricting these fixtures to support image input.
    ...(specs.some(
      (spec) =>
        spec.includes("conversation-session-v4-attachment-layout.test.ts") ||
        spec.includes("conversation-session-stop-tool-results.test.ts"),
    )
      ? { inputModalities: ["text", "image"] as const }
      : {}),
    ...(appMaxOutputTokens !== undefined ? { maxOutputTokens: appMaxOutputTokens } : {}),
    reasoningLevel: reasoning(),
    ...(visibility ? { enabled: visibility !== "hidden" } : {}),
  });
  const provider = (params: {
    apiKey?: string;
    baseURL?: string;
    enabled?: boolean;
    id: string;
    label: string;
    models: PersonalProviderConfigSeed["models"];
    visibility?: "visible" | "hidden";
  }): PersonalProviderConfigSeed => ({
    apiFormat: "anthropic-messages",
    apiKey: params.apiKey ?? apiKey,
    baseURL: params.baseURL ?? anthropicBaseURL,
    enabled: params.enabled ?? true,
    id: params.id,
    label: params.label,
    models: params.models,
    ...(params.visibility ? { visibility: params.visibility } : {}),
  });
  const appProviders: PersonalProviderConfigSeed[] = [
    provider({
      id: e2eProviderPreset.providerId,
      label: e2eProviderPreset.providerName,
      models: [
        model(e2eProviderPreset.model),
        ...(e2eProviderPresetName === "env" ? [model(E2E_PROVIDER_SECONDARY_MODEL)] : []),
      ],
    }),
    ...(e2eProviderPresetName === "env"
      ? [
          provider({
            id: E2E_PROVIDER_ALTERNATE_PROVIDER_ID,
            label: E2E_PROVIDER_ALTERNATE_PROVIDER_NAME,
            models: [model(E2E_PROVIDER_SECONDARY_MODEL)],
          }),
        ]
      : []),
    ...(subagentRuntimeCatalogReasoningSpec
      ? [
          provider({
            id: SUBAGENT_RUNTIME_CATALOG_PROVIDER_ID,
            label: SUBAGENT_RUNTIME_CATALOG_PROVIDER_NAME,
            // I68 verifies four-tier parent/child request isolation; the generic high/max fixture cannot replace its explicit Option Spec.
            models: [
              {
                ...model(SUBAGENT_RUNTIME_CATALOG_MODEL),
                maxOutputTokens: 32_000,
                reasoningLevel: {
                  values: ["low", "medium", "high", "xhigh"],
                  map: '{"thinking":{"type":"enabled","budget_tokens":reasoningLevel == "low" ? 4000 : reasoningLevel == "medium" ? 8000 : reasoningLevel == "high" ? 16000 : 31999},"output_config":{"effort":reasoningLevel}}',
                },
              },
            ],
          }),
        ]
      : []),
    ...(modelProviderListFilteringSpec
      ? [
          provider({
            id: "e2e-hidden-provider",
            label: "Hidden Provider",
            models: [model("hidden-provider-model")],
            visibility: "hidden",
          }),
          provider({
            id: "e2e-visible-provider-hidden-model",
            label: "Visible Provider With Hidden Model",
            models: [model("visible-companion-model"), model("hidden-model", "hidden")],
          }),
          provider({
            enabled: false,
            id: "e2e-hidden-disabled",
            label: "Hidden Disabled Provider",
            models: [model("hidden-disabled-model")],
          }),
          provider({
            apiKey: "",
            id: "e2e-hidden-no-key",
            label: "Hidden No Key Provider",
            models: [model("hidden-no-key-model")],
          }),
          provider({
            baseURL: "",
            id: "e2e-hidden-no-endpoint",
            label: "Hidden No Endpoint Provider",
            models: [model("hidden-no-endpoint-model")],
          }),
          provider({
            baseURL: `${anthropicBaseURL}/builtin-personal-conflict`,
            id: "e2e-zai-template-provider",
            label: "Z.ai Template Provider E2E",
            models: [model("glm-5.3")],
          }),
        ]
      : []),
  ];
  for (const provider of appProviders) {
    await seedPersonalProviderConfig(E2E_APP_PROVIDER_CONFIG_FILE, provider);
  }
  await seedPersonalDefaultModelSelection(E2E_APP_PROVIDER_CONFIG_FILE, {
    providerId: e2eProviderPreset.providerId,
    modelId: e2eProviderPreset.model,
    // Remote Provisioning only accepts a complete model selection; a default model missing a thinking tier would make the SSH first connection and
    // OP10 new sessions fall back to the Registry recommendation. Models without thinking capability also explicitly select disabled.
    options: { reasoningLevel: readE2EThoughtLevel() || "disabled" },
  });
}

function buildUpstreamE2EAnthropicBaseUrl() {
  const baseURL = upstreamE2EBaseUrl.replace(/\/+$/u, "");
  return baseURL.endsWith("/anthropic") ? baseURL : `${baseURL}/anthropic`;
}

// The launcher and workers share the same file budget rules, avoiding globs and explicit files taking two different caps.
function resolveMochaTimeout(specs: string[]): number {
  const pluginNoGitGitHubArchiveE2E = specs.some((spec) =>
    spec.includes(PLUGIN_NO_GIT_GITHUB_ARCHIVE_SPEC),
  );
  const workspacePluginRemoteExplicitSyncE2E = specs.some((spec) =>
    spec.includes("conversation-session-plugin-remote-explicit-sync-workspace.test.ts"),
  );
  return (
    Math.max(
      requestSecuritySpecTimeout(specs, 120000),
      ...[
        {
          // The standalone SSH case must wait for the real first install; the outer WDIO timeout must not cut off before the budget the case declares.
          matched: specs.some((spec) => spec.endsWith("settings-ui-polish-ssh.test.ts")),
          ms: 10 * 60_000,
        },
        {
          // This case includes a real SSH first install, directory reuse, settings navigation, 16 screenshots and reconnecting to the original directory;
          // probe validation and leftover daemon recovery also go through a real first install and fault recovery, and must not be cut off before the state assertions.
          // The Mocha outer layer must match the case's 15-minute budget, and must not be cut off by the default 120 seconds during first-install unpacking.
          // The five-tool real-resource candidate likewise includes serial unpacking and document processing; the first round was already cut off by the outer layer during LO unpacking.
          // The other preinstalled candidates also declare 3-15 minute budgets inside the case, but this.timeout inside a case cannot change the outer timer,
          // and previously only real-loopback was let through, so the other candidates were still cut off at 120 seconds.
          matched: specs.some(
            (spec) =>
              spec.endsWith("conversation-session-remote-sidebar-menus.test.ts") ||
              spec.endsWith("conversation-session-ssh-probe-validation.test.ts") ||
              spec.endsWith("conversation-session-remote-restart-stale-daemon-ssh.test.ts") ||
              spec.endsWith("conversation-session-web-remote-project-directory.test.ts") ||
              spec.endsWith("conversation-session-web-remote-unread.test.ts") ||
              spec.endsWith("conversation-session-web-remote-unread-ssh.test.ts") ||
              spec.endsWith("conversation-session-r3-ui-pairwise.test.ts") ||
              spec.endsWith("conversation-session-remote-accessibility.test.ts") ||
              spec.endsWith("conversation-session-project-settings-return.test.ts") ||
              spec.endsWith("conversation-session-remote-settings-safeguards.test.ts") ||
              spec.endsWith(
                "conversation-session-remote-workspace-folder-unresponsive-ssh.test.ts",
              ) ||
              spec.endsWith("conversation-session-ssh-unsupported-target-errors.test.ts") ||
              spec.endsWith("conversation-session-remote-shared-root-peer-host-ssh.test.ts") ||
              spec.endsWith("conversation-session-remote-server-root-replaced-ssh.test.ts") ||
              spec.endsWith("conversation-session-web-remote-terminal.test.ts") ||
              spec.endsWith("conversation-session-web-remote-terminal-ssh.test.ts") ||
              spec.endsWith(
                "conversation-session-rpn-18-concurrent-remote-task-navigation.test.ts",
              ) ||
              // Draft model migration and the Built-in refresh cadence both wait for the 60-second interval from the server to expire, and the former also includes several restarts.
              spec.endsWith("conversation-session-draft-model-migration.test.ts") ||
              spec.endsWith("provider-builtin-refresh-cadence.test.ts") ||
              /conversation-session-preinstalled-tools-[a-z-]+\.test\.ts$/.test(spec),
          ),
          ms: 15 * 60_000,
        },
        {
          // This regression deliberately blocks the filesystem thread and waits for several directory deadlines; keep the original 25-minute total budget,
          // each directory operation's own failure deadline is unchanged, and it must not be cut off by the generic 120 seconds before reaching the recovery assertions.
          // On Windows, Defender scans unpacked files one by one for real-loopback; the case measured 14 minutes 11 seconds,
          // leaving under 1 minute of margin on 15 minutes; widened alone to 25 minutes, matching the budget inside the case.
          matched: specs.some(
            (spec) =>
              spec.endsWith(
                "conversation-session-remote-workspace-folder-thread-exhaustion-ssh.test.ts",
              ) ||
              spec.endsWith("conversation-session-preinstalled-tools-real-loopback.test.ts") ||
              // Bug cause: after promotion, the runner strips the manual-review wait budget from remote cases and the outer layer falls back to 120 seconds,
              // which a real SSH first install plus connection already uses up, so RPR-01 is cut off before the Composer assertions. Matches the 25 minutes inside the case.
              spec.endsWith("conversation-session-remote-composer-plan-reselect.test.ts") ||
              spec.endsWith(
                "conversation-session-remote-composer-plan-switch-wait-provisioning.test.ts",
              ),
          ),
          ms: 25 * 60_000,
        },
        {
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-preinstalled-tools-builtin-cdn.test.ts"),
          ),
          ms: 60 * 60_000,
        },
        {
          // Reason the case is unstable: RDUX15 serially goes through the background connections of the four SSH and Docker entries, declaring a 20-minute budget inside the case,
          // but this.timeout cannot override the outer layer, and under high load it is cut off at 120 seconds in the Docker segment (Error: Timeout).
          // The remote draft serially covers first install, desktop/phone recovery and the local first send, and likewise declares a 20-minute budget.
          // The install-environment lane also keeps the original 20 minutes, including a real first install and restricted-target checks.
          matched: specs.some(
            (spec) =>
              spec.endsWith("conversation-session-background-connection.test.ts") ||
              spec.endsWith("conversation-session-remote-draft-prewarm.test.ts") ||
              spec.endsWith("conversation-session-r3-install-environment.test.ts") ||
              spec.endsWith("conversation-session-project-device-visibility-ssh.test.ts"),
          ),
          ms: 20 * 60_000,
        },
        {
          // The walkthrough case serially completes a real first install, failure/cancel/background, the settings page and container-stop disconnect recovery, with screen recording throughout;
          // Matches the 30-minute budget inside the case.
          // The OS service fallback and the real dual-version upgrade likewise keep their own original 30-minute budgets.
          matched: specs.some(
            (spec) =>
              spec.endsWith("conversation-session-remote-ui-walkthrough.test.ts") ||
              spec.endsWith("conversation-session-r3-daemon-service-fallback.test.ts") ||
              spec.endsWith("conversation-session-release-3163-upgrade.test.ts"),
          ),
          ms: 30 * 60_000,
        },
        {
          // Bug cause: the full data-sync demo records by chapter and verifies six kinds of config; the original 90-minute budget was only written in
          // the test body; the WDIO outer layer still cut off at 120 seconds, so normal chapters exited before finishing with no final facts.
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-remote-data-sync-demo-walkthrough.test.ts"),
          ),
          ms: 90 * 60_000,
        },
        {
          // A same-version different-SHA update must first trigger the running-task guard, then cancel/confirm and reconnect;
          // the outer 120 seconds once cut off during the guard wait; the case's original 35-minute budget must be kept.
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-r3-server-update.test.ts"),
          ),
          ms: 35 * 60_000,
        },
        {
          // The phone case serially completes a real SSH install, relay pairing and offline recovery; sync its original budget,
          // avoiding WDIO cutting off at the default 120 seconds while the phone is offline; this.timeout cannot override the outer layer.
          // DSYNC-18's local six-kinds-of-config verification likewise declares 40 minutes; after the outer layer cuts off early, the async steps
          // keep running and contend with the next case for the input box; the budget must be applied before entering the test body.
          matched: specs.some(
            (spec) =>
              spec.endsWith("conversation-session-r3-mobile.test.ts") ||
              spec.endsWith("conversation-session-r3-mobile-permission.test.ts") ||
              spec.endsWith("conversation-session-local-config-runtime-usage.test.ts"),
          ),
          ms: 40 * 60_000,
        },
        {
          matched:
            pluginNoGitGitHubArchiveE2E ||
            workspacePluginRemoteExplicitSyncE2E ||
            specs.some((spec) => spec.endsWith("conversation-session-subagent-cross-host.test.ts")),
          ms: 600000,
        },
        {
          // SHR14/SHR17 serially run two workspaces, four rounds of parent/child requests and settings saves; the case declares
          // this.timeout(240000), but the outer Mocha wrapper cuts off at 120 seconds first (measured about 130 seconds on Windows).
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-subagent-multi-workspace.test.ts"),
          ),
          ms: 240000,
        },
        {
          // HK20 includes creating a worktree, entering the settings page twice and 8 sets of layout screenshots; the case declares 180 seconds;
          // this.timeout inside the case cannot break past the outer 120 seconds, so the same budget must be registered here.
          // Write literals: e2eSpecAdmission.test.ts only extracts this function body to evaluate, and module constants are undefined there.
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-hook-trust-worktree.test.ts"),
          ),
          ms: 180000,
        },
        {
          // Fix reason: this.timeout inside the following cases cannot break past the outer 120 seconds, and on Windows all were measured to be cut off:
          // SIP serially verifies multi-entry recommendations and takes screenshots at multiple widths and in two themes (about 10 minutes); the plugin marketplace's 17 review steps
          // are screen-recorded throughout (about 5 minutes); the Highspeed draw includes two restarts (about 5 minutes); VP13 serially completes desktop project
          // operations, phone pairing and draft recovery. Budgets match those declared inside the cases.
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-start-plan-independent.test.ts"),
          ),
          ms: 900000,
        },
        {
          matched: specs.some(
            (spec) =>
              spec.endsWith("plugin-management-ui-market.test.ts") ||
              spec.endsWith("conversation-session-virtual-project-mobile.test.ts"),
          ),
          ms: 600000,
        },
        {
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-highspeed-card.test.ts"),
          ),
          ms: 420000,
        },
        {
          // The background Bash cold-recovery regression waits for the real child to finish, the 120s publisher grace and the 60s cleanup tick.
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-background-bash-output.test.ts"),
          ),
          ms: 360000,
        },
        {
          // Long-stability cases run for their existing round counts; the outer layer must not exit after the first round on an ordinary case's two-minute budget.
          matched: specs.some((spec) =>
            spec.endsWith("conversation-session-r3-soak-reconnect.test.ts"),
          ),
          ms: 150 * 60_000,
        },
        {
          matched: specs.some((spec) => spec.endsWith("conversation-session-r3-soak-dual.test.ts")),
          ms: (() => {
            const minutes = Number(process.env.R3_SOAK2_MINUTES || "25");
            // Illegal values are still reported explicitly by the case itself; here only the valid budget matching the original case is provided.
            return ((Number.isFinite(minutes) && minutes > 0 ? minutes : 25) + 20) * 60_000;
          })(),
        },
      ]
        .filter((budget) => budget.matched)
        .map((budget) => budget.ms),
    ) + manualReviewHoldMs
  );
}

export const config: WebdriverIO.Config = {
  runner: "local",
  // Fix reason: waitUntil's timeout cannot interrupt a WebDriver HTTP request already sent internally;
  // a bad ContextId in a hook stalls for minutes with the default 120 seconds and 3 retries, so a hard boundary must be set at the protocol layer.
  connectionRetryCount: E2E_WEBDRIVER_REQUEST_LIMITS.retryCount,
  // executeAsyncScript's in-browser script timeout and WDIO's HTTP timeout to Chromedriver
  // are two independent limits; the public-network Archive case must have both cover the Agent's 180-second download cap.
  connectionRetryTimeout: pluginNoGitGitHubArchiveE2E
    ? 300_000
    : E2E_WEBDRIVER_REQUEST_LIMITS.timeoutMs,
  runnerEnv: {
    E2E_PROVIDER_ALTERNATE_MODEL: E2E_PROVIDER_SECONDARY_MODEL,
    E2E_PROVIDER_ALTERNATE_PROVIDER_ID,
    E2E_PROVIDER_ALTERNATE_PROVIDER_NAME,
    E2E_PROVIDER_HTTP_MODE: upstreamE2EHttpMode,
    [REQUESTED_UPSTREAM_HTTP_MODE_ENV]: requestedUpstreamE2EHttpMode ?? "",
    E2E_PROVIDER_MODEL: resolveActiveE2EProviderEnv().model,
    E2E_PROVIDER_ID: resolveActiveE2EProviderEnv().providerId,
    E2E_PROVIDER_NAME: resolveActiveE2EProviderEnv().providerName,
    E2E_PROVIDER_PRESET: e2eProviderPresetName,
    ...requestSecurityWorkerEnv(process.env),
    E2E_PROVIDER_THOUGHT_LEVEL: resolveActiveE2EProviderEnv().thoughtLevel,
    ...(upstreamE2EHttpMode === "replay"
      ? { E2E_PROVIDER_API_KEY: E2E_PROVIDER_REPLAY_API_KEY }
      : {}),
    HOME: E2E_HOME_DIR,
    USERPROFILE: E2E_HOME_DIR,
    SPARK_CREDENTIAL_SECRET:
      resolveE2ECredentialSecret(configuredE2ESpecs, process.env.SPARK_CREDENTIAL_SECRET) ?? "",
    // PLM-LC-010 uses a non-ZCODE_ prefix to verify the plugin MCP's Claude-compatible env expansion.
    // The value is only for the fixture to hash-compare; neither tool results nor screenshots may echo the original value.
    E2E_PLUGIN_RUNTIME_SECRET: "e2e-plugin-runtime-secret-fixture-20260718",
    VITE_ZCODE_E2E_STORE_BRIDGE: "1",
    SPARK_AGENT_SERVER_ARGS_JSON: "",
    SPARK_AGENT_SERVER_COMMAND: "",
    SPARK_DATA_BASE_DIR: E2E_HOME_DIR,
    SPARK_BUILTIN_PROVIDER_CONFIG_FILE:
      INITIAL_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ?? E2E_DEFAULT_ZCODE_BUILTIN_PROVIDER_CONFIG_FILE,
    SPARK_DESKTOP_APPLICATION_NAME: "ZCode E2E",
    SPARK_DESKTOP_HOME_DIR: E2E_HOME_DIR,
    SPARK_DESKTOP_USE_ELECTRON_DEFAULT_USER_DATA: "1",
    SPARK_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: "1",
    SPARK_E2E_HOME_DIR: E2E_HOME_DIR,
    SPARK_E2E_ARTIFACT_DIR: e2eReporter.artifactDir,
    SPARK_E2E_DEFER_APP_DATA_CLEANUP: "1",
    SPARK_E2E_RUN_ID: E2E_RUN_ID,
    SPARK_ENV: "test",
    // Fix reason: ordinary E2E's SPARK_ENV=test routes the config interface to the test domain;
    // request-safety capture and the standalone live-team explicitly override to the production control plane, and other cases keep the original behavior.
    ...getE2EProviderEndpointEnv(configuredE2ESpecs, e2eProviderPresetName, upstreamE2EHttpMode),
    ...(process.env.SPARK_TELEMETRY_PARITY_CAPTURE_PATH?.trim()
      ? {
          SPARK_TELEMETRY_PARITY_CAPTURE_PATH: process.env.SPARK_TELEMETRY_PARITY_CAPTURE_PATH,
        }
      : {}),
    ...(process.env.SPARK_TELEMETRY_PARITY_VARIANT?.trim()
      ? {
          SPARK_TELEMETRY_PARITY_VARIANT: process.env.SPARK_TELEMETRY_PARITY_VARIANT,
        }
      : {}),
  },
  framework: "mocha",
  reporters: ["spec"],
  maxInstances: e2eMaxInstances,
  maxInstancesPerCapability: e2eMaxInstances,
  ...(containerE2E
    ? {
        autoXvfb: true,
        xvfbAutoInstall: false,
        xvfbMaxRetries: 5,
        xvfbRetryDelay: 1500,
      }
    : {}),
  services: [
    [
      // Bug root cause: the old Electron service swallows ContextId failures, and reloadSession does not re-run
      // service.before; the local module keeps the official launcher while adding strict readiness and onReload.
      E2E_ELECTRON_SERVICE_MODULE_PATH,
      {
        // Bugfix: rootDir is only used so wdio-electron-service reads the desktop package.json;
        // the Electron executable sits in different places under pnpm hoisted / isolated layouts, so appEntryPoint mode
        // must no longer hard-join node_modules/.bin/electron from rootDir.
        rootDir: DESKTOP_DIR,
      },
    ],
  ],
  capabilities: [
    {
      browserName: "electron",
      browserVersion: ELECTRON_VERSION,
      "wdio:electronServiceOptions": {
        appArgs: [
          ...(E2E_PACKAGED_APP_BINARY_PATH ? [] : [`--app=${E2E_APP_ENTRY_POINT}`]),
          "--no-sandbox",
          // Voice input E2E (docs/chat/composer-voice-input.md): uses the Chromium fake microphone device,
          // without touching real devices or popping up system authorization; other cases do not call getUserMedia and are unaffected.
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          // Fix reason: environment variables do not appear in the process command line; pass both the runId and the HOME identity,
          // so cross-platform cleanup hits the current run first, and keep a path-level fallback for Windows shards.
          buildE2ERunIdArg(E2E_RUN_ID),
          createWindowsE2EHomeMarkerArg(E2E_HOME_DIR),
          // Fix reason: the Windows CI runner runs as a LocalSystem service in session 0 with no mouse device,
          // so Chromium reports `(hover: none)`; Tailwind v4's hover:/group-hover: variants are all wrapped in
          // `@media (hover:hover)`, so hover action bars such as fork/feedback never show (locally
          // primaryHoverType=1 reproduces "the v4 fork button does not appear" reliably). E2E simulates a desktop user with a mouse,
          // so hover/fine pointer is declared explicitly here, keeping media features consistent across platform runners.
          "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
        ],
        appBinaryPath: ELECTRON_APP_BINARY_PATH,
      },
      "goog:chromeOptions": {
        // Fix reason: Electron's `--app=<main>` permanently keeps a
        // chrome-error://chromewebdata/ app target. After exposing the app to ChromeDriver,
        // during session start/stop in long batches the current handle may land on the error shell again; here only
        // the page target corresponding to a BrowserWindow is allowed, so a session that is not ready fails instead of binding the wrong window.
        windowTypes: ["page"],
        args: [...(containerE2E ? containerChromeArgs : [])],
      },
      ...(containerE2E
        ? {
            "wdio:chromedriverOptions": {
              // Fix reason: pin the container cache, avoiding re-downloading Chromedriver from /tmp every round.
              cacheDir: E2E_BROWSER_DRIVER_CACHE_DIR,
            },
          }
        : {}),
    },
  ],
  specs: configuredE2ESpecs,
  // Fix reason: the upstream provider e2e needs a real upstream key, and default full e2e should not start a worker that "skips but still occupies a browser".
  // Otherwise it would share and reset .e2e-home with smoke, showing up as a white-screen temporary test window or never reaching the default workspace.
  exclude: [
    ...(upstreamProviderSpecRequested ? [] : [UPSTREAM_PROVIDER_SPEC]),
    ...(manualReviewE2E ? [] : [MANUAL_REVIEW_SPEC_GLOB]),
    ...resolveEnvironmentGatedFormalSpecExcludes({
      env: process.env,
      targeted: isExplicitE2ESpecSelection(requestedE2ESpecs),
    }),
    // Bugfix: the MR auto gate can temporarily quarantine known-flaky formal specs, but the local default
    // `test:e2e` is unaffected, avoiding permanently hiding flaky cases from the developer regression entry.
    ...requestedE2EExcludeSpecs,
  ],
  mochaOpts: {
    // Bug root cause: the WDIO config beforeSuite runs through executeHooksWithArgs, where an ordinary exception is
    // logged and then resolved, so a bad session still enters product cases. Only a native Mocha root hook counts a
    // preflight rejection as a hook failure and stops before the test body.
    rootHooks: createE2ERendererBridgeRootHooks(
      async () => {
        await measureE2ELifecyclePhase(
          "before-suite",
          { specs: currentE2EWorkerSpecs },
          async () => {
            await runE2ERendererBridgePreflight(currentE2EWorkerSpecs);
            await bindPrelaunchedElectronSession(browser, prelaunchedElectronOwner);
          },
        );
      },
      () => currentE2EBeforeSessionError,
    ),
    ui: "bdd",
    // Targetless tasks in the remote queue can verify the local control directly (such as MP-UI-05). Default desktop regression does not filter.
    ...(process.env.SPARK_E2E_MOCHA_GREP?.trim()
      ? { grep: process.env.SPARK_E2E_MOCHA_GREP.trim() }
      : {}),
    // Fix reason: real model config + first-session warmup may exceed 30s; keep a wider per-case cap, avoiding Mocha cutting off before the upstream response arrives.
    // The real GitHub Archive smoke downloads the Claude official marketplace and the target plugin; the E2E capture proxy also
    // records the full binary response, so the 120-second cap that only covers local fixtures cannot be kept.
    // WPL-011 goes through SSH assets, the marketplace mirror, remote install and runtime refresh;
    // a fixed 120 seconds would cut the case off before the UI has a chance to report the concrete sync result.
    // Bug root cause: the Mocha adapter wraps cases by the config timeout before entering the test body,
    // so this.timeout inside a case cannot add budget for the manual hold stage. An explicit hold only extends
    // manual-review runs, leaving ordinary E2E's 120-second cap unchanged.
    // Fix reason: the old form was a nested ternary taking the first match in order of appearance; when one shard contained several long-budget specs,
    // a smaller budget placed earlier would cut off a later, longer case (for example 240s cutting off background-bash's 360s).
    // Changed to take the maximum over all matching budgets, so new branches are order-independent.
    timeout: resolveMochaTimeout(configuredE2ESpecs),
  },
  async onPrepare() {
    try {
      e2eReporter.prepare(configuredE2ESpecs);
      await measureE2ELifecyclePhase("prepare", { specs: configuredE2ESpecs }, async () => {
        await cleanupE2EElectronProcesses("onPrepare");
        await cleanupE2EDirectory("onPrepare", E2E_CHROMIUM_USER_DATA_ROOT_DIR, true);
        // Bug root cause: beforeSession happens inside the WDIO worker, while the Electron/ChromeDriver
        // startup chain inherits the environment from when the launcher spawned the worker. If the reset mock only started at the worker,
        // Main -> Host would keep requesting the real Spark domain; so like the upgrade mock it starts before dispatching workers,
        // and passes the same dynamic port to Electron and the test controller through the environment.
        await startCodingPlanTeamMockIfNeeded(configuredE2ESpecs);
        if (codingPlanTeamMockBaseUrl) {
          // Once the WDIO config explicitly provides runnerEnv it no longer passes through the launcher's process.env; the
          // dynamic port allocated in onPrepare must be written back to runnerEnv so that worker/ChromeDriver/Electron
          // inherit the same mock, rather than another service started in beforeSession that only test code can reach.
          if (!config.runnerEnv) {
            // Fail fast: when runnerEnv is removed, Object.assign into a temporary object silently drops the port,
            // showing up as the mock inside the worker being unreachable, much harder to debug than failing directly here.
            throw new Error(
              "wdio config 缺少 runnerEnv，coding plan reset mock 端口无法透传给 worker",
            );
          }
          Object.assign(config.runnerEnv, {
            [CODING_PLAN_TEAM_MOCK_BASE_URL_ENV]: codingPlanTeamMockBaseUrl,
            ...(offPeakTeamGateway
              ? { SPARK_OFFPEAK_MOCK_PORT: String(offPeakTeamGateway.port) }
              : {}),
          });
        }
        // Bugfix: the Coding Plan webview origin is a Vite compile-time constant; the mock must start and inject env before
        // the build, otherwise the renderer bakes in the online official-site origin.
        await startCodingPlanUpgradeE2EMock(configuredE2ESpecs, {
          prepareForBuild: true,
        });
        const codingPlanUpgradeMockBaseUrl =
          process.env[CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV]?.trim();
        if (codingPlanUpgradeMockBaseUrl) {
          // Formal Rewards cases use a self-hosted web page and do not depend on the developer's localhost:3000 service.
          if (configuredE2ESpecs.some((spec) => spec.includes("marketing-touch-rewards"))) {
            process.env.VITE_REWARDS_WEBVIEW_ORIGIN = codingPlanUpgradeMockBaseUrl;
          }
          if (!config.runnerEnv) {
            throw new Error(
              "wdio config 缺少 runnerEnv，coding plan upgrade mock 端口无法透传给 worker",
            );
          }
          Object.assign(config.runnerEnv, {
            [CODING_PLAN_UPGRADE_MOCK_BASE_URL_ENV]: codingPlanUpgradeMockBaseUrl,
          });
        }
        const buildAndStage = async () =>
          withE2EDesktopBuildLock({}, async () => {
            prepareDesktopAppBuild();
            if (!E2E_PACKAGED_APP_BINARY_PATH) await stageDesktopE2EAppOutput();
          });
        // Sub-step timing is written to lifecycle-events.ndjson and summary.md, to locate where preparation time goes.
        await measureE2ELifecyclePhase(
          "prepare:desktop-build",
          { specs: configuredE2ESpecs },
          async () => {
            // An old coverage report only has a path and cannot prove the source version; a reused build must not retroactively vouch for the current working tree.
            if (process.env.SPARK_E2E_SOURCE_EVIDENCE === "1") {
              await withE2ESourceEvidence({
                freshBuild:
                  !E2E_PACKAGED_APP_BINARY_PATH && !shouldReuseDesktopE2EBuild(process.env),
                captureSources: () => captureWorkspaceSources(REPO_ROOT),
                build: buildAndStage,
                appOutputDir: E2E_APP_OUTPUT_DIR,
                artifactDir: e2eReporter.artifactDir,
              });
            } else await buildAndStage();
          },
        );
        // The agent must be built before the remote release: each target of the remote release reuses this round's single bundle.
        const agentBundleBuiltThisRun = await measureE2ELifecyclePhase(
          "prepare:agent-build",
          { specs: configuredE2ESpecs },
          () => prepareSparkAgentServer(),
        );
        if (!E2E_PACKAGED_APP_BINARY_PATH)
          await prepareSshRemoteReleaseForRun(configuredE2ESpecs, agentBundleBuiltThisRun);
        // Official packages use the bundled CLI, whose template seed source differs, so no warmup; when the template is missing each HOME cold-seeds as usual.
        if (!E2E_PACKAGED_APP_BINARY_PATH) {
          await measureE2ELifecyclePhase(
            "prepare:plugin-cache",
            { specs: configuredE2ESpecs },
            async () => {
              if (E2E_SHARED_PLUGIN_CACHE_KEY) {
                // The same CLI is seeded only once; once built, the template is read-only, and each HOME copies from the template as before
                await ensureSharedSnapshot({
                  cacheRoot: resolve(E2E_SHARED_STAGE_DIR, "official-plugin-cache"),
                  key: E2E_SHARED_PLUGIN_CACHE_KEY,
                  build: (templateHome) =>
                    prepareOfficialPluginCacheTemplate({
                      cliEntryPoint: SPARK_CLI_ENTRYPOINT,
                      templateHome,
                    }),
                });
                return;
              }
              await prepareOfficialPluginCacheTemplate({
                cliEntryPoint: SPARK_CLI_ENTRYPOINT,
                templateHome: E2E_OFFICIAL_PLUGIN_CACHE_TEMPLATE_HOME,
              });
            },
          );
        }
      });
    } catch (error) {
      // Fix reason: WDIO records an onPrepare exception as a hook error and keeps dispatching workers,
      // so a build failure turns into dozens of DevToolsActivePort/bridge timeout noises that hide the real cause.
      console.error("[e2e] fatal onPrepare failure", error);
      process.exit(1);
    }
  },
  onWorkerStart(cid, _caps, specs) {
    e2eRunnerFinalizationGuard.disarm();
    e2eWorkerLifecycleStarts.set(cid, {
      specs,
      startedAt: new Date(),
    });
  },
  async beforeSession(_config, capabilities, specs, cid) {
    // A glob cannot hit the file budget in the launcher; it must be filled in by the worker's actual file before Mocha initializes.
    // Keep configs that explicitly set a larger value or turn the timer off; the already-started outer timer cannot be corrected inside the case.
    _config.mochaOpts = {
      ..._config.mochaOpts,
      timeout:
        _config.mochaOpts?.timeout === 0
          ? 0
          : Math.max(_config.mochaOpts?.timeout ?? 0, resolveMochaTimeout(specs)),
    };
    console.log(`[e2e] worker ${cid} Mocha timeout: ${_config.mochaOpts.timeout}ms`);
    // Likewise: the public-network Archive case's WebDriver HTTP cap (see connectionRetryTimeout) is widened by the worker's actual file,
    // and a full glob run must not widen this hard boundary for all specs.
    if (specs.some((spec) => spec.includes(PLUGIN_NO_GIT_GITHUB_ARCHIVE_SPEC))) {
      _config.connectionRetryTimeout = Math.max(_config.connectionRetryTimeout ?? 0, 300_000);
    }
    // Bugfix: existing e2e reads and writes ~/.spark/v2; if multiple specs reuse the real HOME,
    // the previous spec's credentials, recent projects and localStorage leak into the next spec,
    // both polluting the developer's local data and making "first launch" assertions random.
    // Here an isolated HOME is prepared for e2e alone and reset before every session starts, so each spec starts from a clean environment.
    // process.env set in onPrepare does not reliably reach the WDIO worker; before Electron starts, the
    // worker clears the custom Agent override again, ensuring database preparation still goes through the bundled resolver.
    currentE2EWorkerSessionSpecs = specs;
    applyUpstreamE2EHttpModeForWorker(specs);
    applyAskUserQuestionClockScaleForWorker(specs);
    applyE2EProviderEnv(specs);
    configureHighspeedE2EMock(specs);
    currentE2EBeforeSessionError = null;
    applyE2EWorkerModelRetryEnv(process.env, specs, configuredModelRetryMaxRetries);
    currentE2EChromiumUserDataDir = resolveE2EWorkerChromiumProfileDir(
      E2E_CHROMIUM_USER_DATA_ROOT_DIR,
      cid,
    );
    const chromeCapabilities = capabilities as {
      "goog:chromeOptions"?: { args?: string[] };
    };
    const chromeOptions = chromeCapabilities["goog:chromeOptions"] ?? {};
    // Fix reason: when all workers reuse and repeatedly delete the same profile, in long batches Chromium
    // leaves behind stale documents, and the CDP target still shows file:// while at runtime it drifts to chrome-error://.
    // Inject a standalone profile by cid before session creation, ensuring worker lifecycles do not pollute each other.
    chromeOptions.args = replaceChromeUserDataDirArg(
      chromeOptions.args ?? [],
      currentE2EChromiumUserDataDir,
    );
    if (
      process.platform === "win32" &&
      specs.some((spec) =>
        spec.replaceAll("\\", "/").endsWith("/settings/general/settings-ui-polish.test.ts"),
      )
    ) {
      // A Windows service session may have no mouse; WebDriver can still inject mouse events, but CSS will not enable hover.
      // Declare desktop mouse capability only for this spec's Electron, preserving real input and product style assertions.
      chromeOptions.args.push(
        "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2",
      );
    }
    const storageDiagnostics =
      process.env.SPARK_E2E_STORAGE_WORKER_DIAGNOSTICS === "1" &&
      specs.some((spec) =>
        spec.endsWith("conversation-session-r3-desktop-settings-authority.test.ts"),
      );
    const credentialOwnerProbe = specs.some((spec) =>
      /system-credential-owner(?:-mcp)?\.test\.ts$/.test(spec),
    );
    if (
      !E2E_PACKAGED_APP_BINARY_PATH &&
      (credentialOwnerProbe ||
        storageDiagnostics ||
        specs.some((spec) =>
          /conversation-session-subagent-(context-boundaries|multi-workspace|cross-host)\.test\.ts/.test(
            spec,
          ),
        ))
    ) {
      // ChromeDriver clears NODE_OPTIONS; the test launch file sets the proxy preload before the official Main is imported.
      // The file sits next to the original Main, keeping the app path; the official Host/CLI resolver and storage preparation are not replaced.
      const entry = resolve(E2E_APP_OUTPUT_DIR, "main/subagent-e2e.mjs");
      const proxy = resolve(
        REPO_ROOT,
        credentialOwnerProbe
          ? "packages/desktop/test/e2e/helpers/credential-owner-probe.mjs"
          : storageDiagnostics
            ? "packages/desktop/test/e2e/helpers/storage-worker-diagnostics.mjs"
            : "packages/desktop/test/e2e/helpers/subagent-config-proxy.mjs",
      );
      // Bug root cause: on Windows `--import="C:\..."` is rejected by the ESM loader as protocol `c:`
      // (ERR_UNSUPPORTED_ESM_URL_SCHEME); the Host utility process inherits NODE_OPTIONS and exits 1
      // at launch, leaving the case stuck waiting for the workspace. The preload is uniformly passed as a file:// URL; macOS/Linux behavior is unchanged.
      const preload = `--import=${JSON.stringify(pathToFileURL(proxy).href)}`;
      const diagnostics = credentialOwnerProbe
        ? `process.env.SPARK_E2E_CREDENTIAL_OWNER_LOG = ${JSON.stringify(resolve(E2E_HOME_DIR, "credential-owner.ndjson"))};\nawait import(${JSON.stringify(pathToFileURL(proxy).href)});\n`
        : storageDiagnostics
          ? `process.env.SPARK_E2E_STORAGE_WORKER_DIAGNOSTICS_DIR = ${JSON.stringify(resolve(e2eReporter.artifactDir, "storage-workers"))};\n`
          : "";
      await writeFile(
        entry,
        `${diagnostics}process.env.NODE_OPTIONS = ${JSON.stringify(preload)};\nawait import(${JSON.stringify(pathToFileURL(E2E_APP_ENTRY_POINT).href)});\n`,
      );
      chromeOptions.args = chromeOptions.args.map((arg) =>
        arg.startsWith("--app=") ? `--app=${entry}` : arg,
      );
    }
    chromeCapabilities["goog:chromeOptions"] = chromeOptions;
    try {
      await measureE2ELifecyclePhase("before-session", { cid, specs }, async () => {
        // Fix reason: when a worker fails before the WebDriver session is created, it does not reliably enter afterSession;
        // the next worker must first clean leftover Electron/host by this round's run id, and must not let an old target
        // keep polluting the new launcher session.
        await cleanupE2EElectronProcesses("beforeSession-start", {
          requireExit: true,
        });
        // Reason: onPrepare and the Electron launcher are not in the same process, so the dynamic port can only be
        // injected in the worker's beforeSession to be inherited by the Main -> Host environment chain.
        await startModelContextBudgetConfigE2EMock(specs);
        // The dynamic workflow rollout likewise can only inject the dynamic port in the worker's beforeSession, so the Main -> Host
        // environment chain inherits the case-local /client/configs gateway.
        await startDynamicWorkflowConfigE2EMock(specs);
        // This SSH case verifies session ownership; set the enabling precondition before Electron starts, avoiding handing the local mock's loopback to the remote.
        if (specs.some((spec) => spec.endsWith("conversation-session-r3-subagent.test.ts"))) {
          process.env.SPARK_DYNAMIC_WORKFLOW_MODE = "alwaysOn";
        }
        const fixtureCredentialSecret = resolveE2ECredentialSecret(
          specs,
          process.env.SPARK_CREDENTIAL_SECRET,
        );
        if (fixtureCredentialSecret) process.env.SPARK_CREDENTIAL_SECRET = fixtureCredentialSecret;
        else delete process.env.SPARK_CREDENTIAL_SECRET;
        // The real public-network smoke must prove the Agent did not secretly fall back to the dev machine's Git; a nonexistent absolute path makes any Git
        // call reliably get ENOENT. Bugfix (mac conversation job, 2026-11-16): it was previously written in the runnerEnv computed by the launcher,
        // where with globs the file-name judgment at runtime is always false; runnerEnv also takes effect for all workers,
        // so it is now set only when this worker runs this spec (each spec exclusively owns a worker process).
        if (specs.some((spec) => spec.includes(PLUGIN_NO_GIT_GITHUB_ARCHIVE_SPEC))) {
          process.env.SPARK_GIT_BINARY = resolve(E2E_HOME_DIR, "missing-bin", "git");
        }
        await runE2EBeforeSessionSetup({
          cid,
          specs,
          configureAgentServerEnv: configureSparkAgentServerEnv,
          configureCodingPlanTeamMockForSpecs,
          recordBeforeSession: e2eReporter.beforeSession,
          resetHome: resetE2EHome,
          startCodingPlanTeamMockIfNeeded,
          startCodingPlanUpgradeMockIfNeeded: startCodingPlanUpgradeE2EMock,
          startUpstreamHttpIfNeeded: startUpstreamE2EHttp,
          startCodingPlanDataPlaneProxyIfNeeded: startCodingPlanDataPlaneProxy,
          startPluginCdnZipFixtureIfNeeded,
          startOffPeakMockIfNeeded: startOffPeakE2EMock,
        });
        // The built-in manifest already has real resources; ordinary cases explicitly use empty resources, avoiding large downloads when unrelated tests start.
        delete process.env.SPARK_E2E_PREINSTALLED_TOOLS_CATALOG;
        delete process.env.SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL;
        delete process.env.SPARK_E2E_PREINSTALLED_TOOLS_EXIT_BEFORE_INIT;
        // PT-30/31: only this case makes the preinstalled process exit before initialization; the other cases' processes start normally.
        if (specs.some((spec) => spec.endsWith("preinstalled-tools-worker-start-failure.test.ts")))
          process.env.SPARK_E2E_PREINSTALLED_TOOLS_EXIT_BEFORE_INIT = "1";
        if (!specs.some((spec) => spec.endsWith("preinstalled-tools-builtin-cdn.test.ts"))) {
          process.env.SPARK_E2E_PREINSTALLED_TOOLS_CATALOG =
            await writeEmptyPreinstalledToolsCatalog(
              resolve(e2eReporter.artifactDir, "preinstall-fixture", cid),
            );
        }
        // Root cause: the preinstalled-resource fixture used to start outside this try; WDIO swallows beforeSession rejections,
        // and when the fixture lacks input or fails to start, the case keeps going in a broken environment. Put it in the same failure channel, intercepted by the root hook.
        if (
          specs.some((spec) =>
            /conversation-session-preinstalled-tools-(?:tracer|controls|agent-switch|remote-context|faults|proxy|delete|release-isolation|clear-data|startup|real-loopback|rewrite|upgrade|python-resource)\.test\.ts$/.test(
              spec,
            ),
          )
        ) {
          preinstalledToolsFixture = await (
            specs.some((spec) => spec.endsWith("preinstalled-tools-python-resource.test.ts"))
              ? (directory: string) => {
                  const artifact = process.env.SPARK_E2E_PYTHON_ARTIFACT;
                  if (!artifact)
                    throw new Error("SPARK_E2E_PYTHON_ARTIFACT must name the real Python artifact");
                  return startPreinstalledToolsRealFixture(directory, artifact);
                }
              : specs.some((spec) => spec.endsWith("preinstalled-tools-rewrite.test.ts"))
                ? startPreinstalledToolsRewriteFixture
                : specs.some((spec) => spec.endsWith("preinstalled-tools-real-loopback.test.ts"))
                  ? async (directory: string) => {
                      const inputs = process.env.SPARK_E2E_PREINSTALL_ARTIFACTS;
                      const upgrade = process.env.SPARK_E2E_PREINSTALL_UPGRADE_ARTIFACT;
                      if (!inputs || !upgrade)
                        throw new Error(
                          "Real loopback requires five artifacts and an upgrade artifact",
                        );
                      const paths = JSON.parse(await readFile(inputs, "utf8")) as string[];
                      return startPreinstalledToolsRealFixture(directory, paths, upgrade);
                    }
                  : specs.some((spec) => spec.endsWith("preinstalled-tools-faults.test.ts"))
                    ? startPreinstalledToolsFaultFixture
                    : specs.some((spec) => spec.endsWith("preinstalled-tools-proxy.test.ts"))
                      ? (directory: string) =>
                          startPreinstalledToolsFaultFixture(directory, { proxy: true })
                      : (directory: string) =>
                          startPreinstalledToolsFixture(
                            directory,
                            specs.some((spec) =>
                              /preinstalled-tools-(?:tracer|upgrade|agent-switch)\.test\.ts$/.test(
                                spec,
                              ),
                            )
                              ? ["qpdf", "libreoffice"]
                              : ["libreoffice"],
                          )
          )(resolve(e2eReporter.artifactDir, "preinstall-fixture"));
          process.env.SPARK_E2E_PREINSTALLED_TOOLS_CATALOG = preinstalledToolsFixture.catalogPath;
          process.env.SPARK_E2E_PREINSTALL_FIXTURE_URL = preinstalledToolsFixture.url;
          // Written at the same moment as the catalog variable; the app reads the base address at startup, unchanged within a case.
          process.env.SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL = preinstalledToolsFixture.cdnBaseUrl;
        }
        if (process.platform === "darwin" && specs.some(isNativeKeychainCredentialSpec)) {
          // Main's first access happens before the UI is ready; native lanes must first prepare the isolated HOME's system-library entry.
          await mkdir(resolve(E2E_HOME_DIR, "Library"), { recursive: true });
          await symlink(
            resolve(userInfo().homedir, "Library/Keychains"),
            resolve(E2E_HOME_DIR, "Library/Keychains"),
            "dir",
          );
        }
        // Client Scenes is a remote-catalog dependency of layout cases; it must override the endpoint after resetHome completes and before Electron
        // starts, ensuring Main -> Host gets the case-local fixture on first import.
        await startClientScenesE2EMockIfNeeded(specs);
        await stopTtftOtlpFixture?.();
        stopTtftOtlpFixture = await prepareTtftOtlpFixture(specs);
        await startRequestSecurityFixture(specs, E2E_HOME_DIR);
        stopOAuthCompletionRaceFixture = await prepareOAuthCompletionRaceFixture(specs);
        stopAccessToken401Fixture = await prepareAccessToken401Fixture({
          specs,
          credentialsFile: E2E_APP_CREDENTIALS_FILE,
          settingsFile: E2E_APP_SETTINGS_FILE,
        });
        stopVoiceInputFixture = await prepareVoiceInputFixture(specs);
        stopWebRemoteControlAuthGateFixture = await prepareWebRemoteControlAuthGateFixture({
          specs,
          credentialsFile: E2E_APP_CREDENTIALS_FILE,
          settingsFile: E2E_APP_SETTINGS_FILE,
          workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
        });
        stopOfficialMcpAuthRoutingFixture = await prepareOfficialMcpAuthRoutingFixture({
          specs,
          credentialsFile: E2E_APP_CREDENTIALS_FILE,
          settingsFile: E2E_APP_SETTINGS_FILE,
          workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
        });
        stopMcpFailureGuidanceFixture = await prepareMcpFailureGuidanceFixture({
          specs,
          credentialsFile: E2E_APP_CREDENTIALS_FILE,
          settingsFile: E2E_APP_SETTINGS_FILE,
          workspacePath: resolve(E2E_HOME_DIR, "SparkProject"),
        });
        // Installed after resetHome and before Electron starts, so that Main -> Host -> Agent all inherit
        // the case-owned PATH; for other specs the helper stays a no-op.
        await installBashPrefixPermissionPnpmShim({
          environment: process.env,
          homeDir: E2E_HOME_DIR,
          specs,
        });
        // Root cause: WDIO probes then releases the port, and ChromeDriver was once found occupied when binding afterwards; the driver allocates and holds the port itself.
        // Each worker exclusively owns one, and an Electron cold restart keeps connecting to this driver, adding no startup retries.
        try {
          e2eChromedriverServer ??= await startE2EChromedriverServer({
            executablePath: resolveE2EChromedriverExecutable({
              explicitPath: process.env.CHROMEDRIVER_PATH,
              electronVersion: ELECTRON_VERSION,
              cacheDir: containerE2E ? E2E_BROWSER_DRIVER_CACHE_DIR : tmpdir(),
            }),
            logPath: resolve(e2eReporter.artifactDir, `chromedriver-${cid}.log`),
          });
          Object.assign(_config, {
            hostname: e2eChromedriverServer.hostname,
            port: e2eChromedriverServer.port,
          });
          if (
            specs.some((spec) =>
              /conversation-session-preinstalled-tools-(?:real-loopback|builtin-cdn)\.test\.ts$/.test(
                spec,
              ),
            )
          ) {
            // The local driver launch context changes the first load of resources; the standalone App starts first, and the driver only connects.
            // Security attributes are not removed and resources are not warmed; the download barrier is still released by the case after connecting.
            prelaunchedElectronOwner = new PrelaunchedElectronOwner({
              binary: ELECTRON_APP_BINARY_PATH,
              args: chromeOptions.args ?? [],
              cwd: DESKTOP_DIR,
              environment: process.env,
              profileDirectory: currentE2EChromiumUserDataDir!,
              logDirectory: resolve(e2eReporter.artifactDir, "direct-app"),
            });
            const app = await prelaunchedElectronOwner.start();
            Object.assign(chromeOptions, { debuggerAddress: app.debuggerAddress });
          }
        } catch (error) {
          // WDIO swallows beforeSession exceptions and keeps starting; here the worker ends directly, forbidding fallback to a second driver.
          console.error("[e2e] ChromeDriver or owned App startup failed", error);
          await disposeOwnedElectron();
          await cleanupE2EElectronProcesses("direct-app-startup-failed", { requireExit: true });
          await e2eChromedriverServer?.stop();
          process.exit(1);
        }
      });
    } catch (error) {
      // Bug root cause: WDIO executeHooksWithArgs swallows beforeSession rejections; save the original
      // failure and hand it to the Mocha root hook to throw, ensuring the product test body does not keep running in a broken environment.
      await disposeOwnedElectron();
      currentE2EBeforeSessionError =
        error ?? new Error("beforeSession setup rejected without an error value");
    }
  },
  async before(_capabilities, specs) {
    // Bug root cause: WDIO puts the project's and wdio-electron-service's before hooks into Promise.all;
    // issuing renderer/CDP commands here would race with the service's ContextId, Puppeteer and window initialization.
    // before only saves worker ownership; browser commands are all deferred to the Mocha root hook's timing barrier.
    currentE2EWorkerSpecs = specs;
  },
  async beforeTest(test) {
    resetDraftRegenerationResend();
    // Fix reason: in the current Electron runner's before hook stage `browser.electron`
    // is not yet injected; only by starting sampling at beforeTest can electron.execute be called continuously.
    await e2eReporter.startUICoverage(browser);
    await e2eReporter.startProcessSampling(browser, currentE2EWorkerSpecs);
    e2eFailureArtifacts ??= new E2EFailureArtifactCollector({
      artifactDir: e2eReporter.artifactDir,
      browser,
    });
    try {
      await e2eFailureArtifacts.start(test);
    } catch (error) {
      // Fix reason: an initialization failure of diagnostic artifacts must not make beforeTest the new root cause of an E2E failure.
      console.warn("[e2e] failure artifact collection could not start", error);
    }
  },
  async beforeCommand(commandName) {
    if (commandName !== "refresh") {
      return;
    }
    try {
      // Fix reason: a renderer refresh rebuilds globalThis.__coverage__; this round's counters must be merged before the page is destroyed,
      // otherwise interactions already exercised before the refresh vanish from the suite coverage.
      await e2eReporter.snapshotUICoverage();
    } catch (error) {
      console.warn("[e2e-coverage] renderer pre-refresh snapshot failed", error);
    }
  },
  async after(_result, _capabilities, specs) {
    await measureE2ELifecyclePhase("after", { specs }, async () => {
      try {
        await e2eReporter.stopProcessSampling(browser, specs);
        await e2eReporter.stopUICoverage();
      } finally {
        // First let ChromeDriver close the renderer normally; the same-process closed listener then triggers
        // app.quit, and afterSession finally verifies the whole process tree has exited.
        await armCurrentElectronAppQuit("after");
        currentE2EWorkerSpecs = [];
      }
    });
  },
  async afterSession() {
    await preinstalledToolsFixture?.stop();
    preinstalledToolsFixture = undefined;
    delete process.env.SPARK_E2E_PREINSTALLED_TOOLS_CATALOG;
    delete process.env.SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL;
    delete process.env.SPARK_E2E_PREINSTALL_FIXTURE_URL;
    delete process.env.SPARK_E2E_PREINSTALLED_TOOLS_EXIT_BEFORE_INIT;
    await measureE2ELifecyclePhase(
      "after-session",
      { specs: currentE2EWorkerSessionSpecs },
      async () => {
        try {
          await disposeOwnedElectron();
          await cleanupE2EElectronProcesses("afterSession", {
            requireExit: true,
            waitForGracefulExit: true,
          });
          if (currentE2EChromiumUserDataDir) {
            await cleanupE2EDirectory("afterSession", currentE2EChromiumUserDataDir, true);
          }
          // Electron/Host/CLI have all exited, so the V8 JSON is now fully sealed; normalize in place
          // before the next worker starts, avoiding a full manual-review accumulating duplicate source maps up to the disk limit.
          e2eReporter.compactNodeCoverage();
        } finally {
          await e2eChromedriverServer?.stop();
          e2eChromedriverServer = undefined;
          await stopRequestSecurityFixture();
          await stopModelContextBudgetConfigE2EMock();
          await stopDynamicWorkflowConfigE2EMock();
          currentE2EElectronAppPid = null;
          await stopOAuthCompletionRaceFixture?.();
          stopOAuthCompletionRaceFixture = null;
          await stopTtftOtlpFixture?.();
          stopTtftOtlpFixture = null;
          await stopWebRemoteControlAuthGateFixture?.();
          stopWebRemoteControlAuthGateFixture = null;
          await stopAccessToken401Fixture?.();
          stopAccessToken401Fixture = null;
          await stopVoiceInputFixture?.();
          stopVoiceInputFixture = null;
          await stopOfficialMcpAuthRoutingFixture?.();
          stopOfficialMcpAuthRoutingFixture = null;
          await stopMcpFailureGuidanceFixture?.();
          stopMcpFailureGuidanceFixture = null;
          currentE2EBeforeSessionError = null;
          e2eFailureArtifacts = null;
          currentE2EWorkerSessionSpecs = [];
          currentE2EChromiumUserDataDir = null;
        }
      },
    );
  },
  onWorkerEnd(cid, exitCode, specs) {
    e2eRunnerFinalizationGuard.arm();
    const workerLifecycle = e2eWorkerLifecycleStarts.get(cid);
    if (!workerLifecycle) {
      return;
    }
    e2eWorkerLifecycleStarts.delete(cid);
    const completedAt = new Date();
    e2eReporter.recordLifecycleEvent({
      cid,
      completedAt: completedAt.toISOString(),
      durationMs: completedAt.getTime() - workerLifecycle.startedAt.getTime(),
      error: exitCode === 0 ? undefined : `worker exited with code ${exitCode}`,
      phase: "worker",
      specs: specs.length > 0 ? specs : workerLifecycle.specs,
      startedAt: workerLifecycle.startedAt.toISOString(),
      status: exitCode === 0 ? "passed" : "failed",
    });
  },
  async afterTest(test, _context, result) {
    const status = resolveWdioTestStatus(result);
    let failureArtifacts;
    const collectionErrors: string[] = [];
    try {
      // clearAppData in the Mocha suite after exits Electron first; afterTest is the last stable moment to read
      // renderer coverage, and WDIO after only keeps the failure fallback.
      await e2eReporter.stopUICoverage();
    } catch (error) {
      console.warn("[e2e-coverage] renderer snapshot failed", error);
      collectionErrors.push(
        `renderer coverage: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      failureArtifacts = await runE2EDiagnosticWithTimeout(
        async () =>
          e2eFailureArtifacts?.complete(test, {
            ...result,
            status,
            errorCategory:
              result.passed || isSkippedWdioStatus(status)
                ? undefined
                : classifyError(
                    result.error instanceof Error
                      ? result.error.message
                      : String(result.error ?? ""),
                  ),
          }),
        E2E_FAILURE_ARTIFACT_COLLECTION_TIMEOUT_MS,
        "E2E failure artifact collection",
      );
    } catch (error) {
      // Fix reason: failure-evidence collection is a diagnostic supplement; an exception in the collector itself must not mask the original E2E failure.
      console.warn("[e2e] failure artifact collection failed", error);
      collectionErrors.push(
        `failure artifacts: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    e2eReporter.recordTestResult(test, result, failureArtifacts, collectionErrors);
  },
  async onComplete(exitCode) {
    e2eRunnerFinalizationGuard.disarm();
    let onCompleteError: unknown;
    try {
      await measureE2ELifecyclePhase("complete", { specs: configuredE2ESpecs }, async () => {
        try {
          await stopUpstreamE2EHttp();
          await stopCodingPlanTeamMock();
          await stopCodingPlanUpgradeE2EMock();
          await stopRequestSecurityFixture();
          await stopModelContextBudgetConfigE2EMock();
          await stopDynamicWorkflowConfigE2EMock();
          await stopClientScenesE2EMock();
          await stopOAuthCompletionRaceFixture?.();
          stopOAuthCompletionRaceFixture = null;
          await stopWebRemoteControlAuthGateFixture?.();
          stopWebRemoteControlAuthGateFixture = null;
          await stopAccessToken401Fixture?.();
          stopAccessToken401Fixture = null;
          await stopVoiceInputFixture?.();
          stopVoiceInputFixture = null;
          await stopOfficialMcpAuthRoutingFixture?.();
          stopOfficialMcpAuthRoutingFixture = null;
          await stopMcpFailureGuidanceFixture?.();
          stopMcpFailureGuidanceFixture = null;
          await stopPluginCdnZipFixture();
        } finally {
          await cleanupE2EElectronProcesses("onComplete");
          // Fix reason: deleting the same app data per worker repeatedly pays for SQLite lock retries; the next
          // beforeSession already handles the reset, and the last worker's HOME is deleted uniformly after all processes exit.
          // Keep the diagnostic scene on failure: when the batch runner (run.mjs) injects SPARK_E2E_KEEP_HOME_ON_FAIL=1,
          // a failed run keeps HOME (setting.json/credentials/db are the key evidence for characterizing a failure;
          // r3-rerun §49 could only infer settings back from run.log because the home was deleted). PASS behavior is unchanged.
          if (exitCode !== 0 && process.env.SPARK_E2E_KEEP_HOME_ON_FAIL === "1") {
            console.warn(`[e2e] keeping failure home for diagnosis: ${E2E_HOME_DIR}`);
          } else {
            await cleanupE2EDirectory("onComplete-home", E2E_HOME_DIR, true);
          }
          await cleanupE2EDirectory("onComplete", E2E_RUN_CACHE_DIR);
        }
      });
    } catch (error) {
      onCompleteError = error;
    } finally {
      e2eReporter.writeSummary(exitCode);
      armE2ERunnerExitWatchdog(exitCode);
    }
    if (onCompleteError) {
      throw onCompleteError;
    }
  },
};
