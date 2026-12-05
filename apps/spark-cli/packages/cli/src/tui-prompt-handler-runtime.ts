// tui-prompt-handler.ts hit the oxlint max-lines cap (400 lines); the process-level preparation inside createApp -
// read dotenv -> locate the session to restore -> mount bootstrap modules -> start the Provider Registry
// resident runtime -> read the default model selection - was split into this file;
// the public surface is still exported from tui-prompt-handler.ts.
import type { SparkAppOptions } from "@spark/bootstrap";
import { loadBootstrapModule } from "./bootstrap-loader.js";
import { loadCliDotenv } from "./env.js";
import { createCliProviderRefreshReporter } from "./provider-runtime-env.js";
import { resolveResumeSession } from "./resume.js";
import type { CliResumeRequest, RunDependencies } from "./cli-types.js";

type ProviderRegistryRuntime = Awaited<
  ReturnType<NonNullable<RunDependencies["startProcessProviderRegistryRuntime"]>>
>;

// Process-level handles reused across App replacement (/new, /resume, /fork): started once for the whole Prompt Handler lifetime,
// shut down symmetrically only at the end-state close. Previously three let closure variables in createTuiSubmitPrompt.
interface TuiProcessRuntimeState {
  providerEndpointRoutingPort: SparkAppOptions["providerEndpointRoutingPort"];
  providerRegistryRuntimePromise: Promise<ProviderRegistryRuntime> | undefined;
  shutdownTelemetry: (() => Promise<void>) | undefined;
}

export const createTuiProcessRuntimeState = (): TuiProcessRuntimeState => ({
  providerEndpointRoutingPort: undefined,
  providerRegistryRuntimePromise: undefined,
  shutdownTelemetry: undefined,
});

// Return type left to inference: in the original in-place createApp these were all inferred local variables; a handwritten interface would instead narrow
// the brand type (SessionId) and the union signature of createSparkApp wrongly.
export async function prepareTuiAppRuntime(
  deps: RunDependencies,
  version: string,
  request: CliResumeRequest,
  state: TuiProcessRuntimeState,
) {
  const env = deps.env ?? process.env;
  const workingDirectory = (deps.cwd ?? process.cwd)();
  const dotenvResult = (deps.loadDotenv ?? loadCliDotenv)({
    cwd: workingDirectory,
    env,
  });

  if (dotenvResult.error) {
    throw new Error(`Failed to load environment file: ${dotenvResult.path}`, {
      cause: dotenvResult.error,
    });
  }

  const sessionId = await resolveResumeSession(request, workingDirectory, env, deps);
  const bootstrapModule = deps.createSparkApp ? undefined : await loadBootstrapModule();
  const createAppFactory = deps.createSparkApp ?? bootstrapModule?.createSparkApp;
  if (!createAppFactory) throw new Error("Spark app factory is unavailable.");
  const prepareTelemetry =
    deps.prepareSparkTelemetryEnv ?? bootstrapModule?.prepareSparkTelemetryEnv;
  if (prepareTelemetry) {
    state.shutdownTelemetry =
      deps.shutdownSparkTelemetry ?? bootstrapModule?.shutdownSparkTelemetry;
  }
  const appEnv = prepareTelemetry
    ? await prepareTelemetry(env, {
        cliVersion: version,
        productVersion: env.SPARK_APP_VERSION,
      })
    : env;
  const startProviderRegistryRuntime =
    deps.startProcessProviderRegistryRuntime ??
    bootstrapModule?.startProcessProviderRegistryRuntime;
  if (!startProviderRegistryRuntime) {
    throw new Error("Provider Registry runtime is unavailable.");
  }
  state.providerRegistryRuntimePromise ??= startProviderRegistryRuntime(
    appEnv,
    deps.skipUserConfig
      ? {}
      : {
          standalone: {
            ...createCliProviderRefreshReporter(),
            ...(deps.userConfigPath ? { legacyCliUserConfigFilePath: deps.userConfigPath } : {}),
          },
        },
  );
  const providerRegistryRuntime = await state.providerRegistryRuntimePromise;
  const configuredDefaultModelSelection = providerRegistryRuntime?.modelSelectionConfigRepository
    ? await providerRegistryRuntime.modelSelectionConfigRepository.read()
    : providerRegistryRuntime?.configuredDefaultModelSelection;
  const createProviderEndpointRoutingPort =
    deps.createProviderEndpointRoutingPort ??
    bootstrapModule?.createDefaultProviderEndpointRoutingPort;
  state.providerEndpointRoutingPort ??= createProviderEndpointRoutingPort?.({
    appVersion: version,
    env,
    projectConfigPath: deps.projectConfigPath,
    skipUserConfig: deps.skipUserConfig,
    userConfigPath: deps.userConfigPath,
    workingDirectory,
  });

  return {
    appEnv,
    configuredDefaultModelSelection,
    createAppFactory,
    providerRegistryRuntime,
    sessionId,
    workingDirectory,
  };
}
