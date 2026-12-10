export interface E2EBeforeSessionSetupOptions {
  cid: string;
  specs: string[];
  configureAgentServerEnv: () => void;
  configureCodingPlanTeamMockForSpecs: (specs: string[]) => Promise<void>;
  recordBeforeSession: (cid: string, specs: string[]) => void;
  resetHome: (specs: string[]) => Promise<void>;
  startCodingPlanTeamMockIfNeeded: (specs: string[]) => Promise<void>;
  startCodingPlanDataPlaneProxyIfNeeded: (specs: string[]) => Promise<void>;
  startCodingPlanUpgradeMockIfNeeded: (specs: string[]) => Promise<void>;
  startUpstreamHttpIfNeeded: (specs: string[]) => Promise<void>;
  startPluginCdnZipFixtureIfNeeded: (specs: string[]) => Promise<void>;
  startOffPeakMockIfNeeded: (specs: string[]) => Promise<void>;
}

export async function runE2EBeforeSessionSetup(options: E2EBeforeSessionSetupOptions) {
  options.recordBeforeSession(options.cid, options.specs);
  // Fix reason: parallel workers' log directories are set by cid inside recordBeforeSession; the agent server is configured
  // afterwards so the child process inherits the worker-specific SPARK_LOG_DIR instead of writing to the shared log file.
  options.configureAgentServerEnv();
  await options.startCodingPlanTeamMockIfNeeded(options.specs);
  // Bug root cause: the Coding Plan mock is shared by the launcher process across the whole WDIO run; reading the configured specs
  // only when the server is created lets AUTH-04's OAuth/catalog mode pollute later specs.
  // Each worker session resets the mode by its own spec before starting Electron, keeping cases isolated.
  await options.configureCodingPlanTeamMockForSpecs(options.specs);
  await options.startUpstreamHttpIfNeeded(options.specs);
  // A mixed batch's ToolSearch must not turn off other workers' account data plane replay; the proxy starts after the current
  // worker's upstream network config completes, avoiding being restored to direct connection by the generic replay initialization.
  await options.startCodingPlanDataPlaneProxyIfNeeded(options.specs);
  await options.startCodingPlanUpgradeMockIfNeeded(options.specs);
  await options.startPluginCdnZipFixtureIfNeeded(options.specs);
  await options.startOffPeakMockIfNeeded(options.specs);
  // Fix reason: HOME deletion, rebuild and fixture seeding are prerequisites of the Electron session startup;
  // the reset must be awaited here, otherwise a new Electron starts with the old HOME during Windows file-lock retries.
  await options.resetHome(options.specs);
}
