import type { ProjectRepositoryContract } from "../../../../services/src/project-storage/contract.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  MutableAccountProviderConfigSource,
  ProviderConfig,
  ProviderConfigMap,
  ZhipuAccountAccessConfig,
  createAccountProviderConfigSnapshot,
  createFailClosedAccountProviderConfigSnapshot,
  type ModelSelectionViewInput,
} from "@spark/provider";
import { NodeProviderRegistryRuntime, createNodeModelSelectionFacade } from "@spark/provider-node";
import {
  createSparkAgentService,
  createSparkTaskServiceAdapter,
  getDataBaseDir,
  setDataBaseDir,
} from "@spark/services/node";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@spark/shared";
import { TaskIndexRepo } from "../../../../services/src/session/taskIndexRepo.js";
import { createSparkTaskIndexSyncer } from "../../../../services/src/spark-agent/sparkTaskIndexSyncer.js";
import { getE2EAppDataPaths } from "./desktop-app.js";

/** Standalone test Host + real stdio Worker; only the account upstream and model HTTP use isolated fixtures. */
export async function createWorkerSelectionIntegration(
  directory = "worker-selection-host",
  options: { workspacePath?: string; cliNodeArgs?: string[] } = {},
) {
  const paths = getE2EAppDataPaths();
  const home = join(paths.homeDir, directory);
  const workspacePath = options.workspacePath ?? join(home, "workspace");
  await mkdir(workspacePath, { recursive: true });
  const previousDataDir = getDataBaseDir();
  setDataBaseDir(home);
  const source = new MutableAccountProviderConfigSource();
  const deliverySource = new MutableAccountProviderConfigSource();
  let deliveryPaused = false;
  const runtimePaths = {
    sparkBuiltinFilePath: resolve("../../config/provider/forge-builtin.json"),
    personalFilePath: join(home, ".spark/v2/provider_config.json"),
  };
  // The standalone Host does not inherit Electron settings. Keep the built-in HTTPS endpoint,
  // and wire the explicit network exit to this round's data-plane proxy, so fake credentials never connect directly and HTTP is not rejected by the official request safety check.
  const httpProxy = process.env.SPARK_HTTP_PROXY?.trim();
  const caCertFile = process.env.SPARK_AGENT_CA_CERT?.trim();
  if (!httpProxy || !caCertFile) throw new Error("Worker 选择回归缺少隔离 HTTPS 数据面代理");
  await mkdir(join(home, ".spark/cli"), { recursive: true });
  await writeFile(
    join(home, ".spark/cli/config.json"),
    JSON.stringify({
      network: { httpProxy, caCertFile, noProxy: process.env.SPARK_NO_PROXY },
    }),
  );
  const runtime = new NodeProviderRegistryRuntime({
    ...runtimePaths,
    accountSource: source,
    watch: false,
    personalPollingIntervalMs: false,
  });
  await runtime.start();
  const config = await runtime.configService.read();
  const individual = BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan;
  const team = BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan;
  const modelId = "GLM-5.3-Flash";
  async function selectAccount(providerId: string) {
    const base = createFailClosedAccountProviderConfigSnapshot(config);
    const providers = new Map(base.providers.entries());
    for (const id of [individual, team]) {
      providers.set(
        id,
        new ProviderConfig({
          access: new ZhipuAccountAccessConfig({ entitled: true }),
          builtinModelIds: [modelId],
        }),
      );
    }
    source.replace(
      createAccountProviderConfigSnapshot(
        config.sparkBuiltinRevision,
        new ProviderConfigMap([...providers]),
        Object.fromEntries(
          [individual, team].map((id) => [
            id,
            {
              availability: "available" as const,
              entitled: true,
              current: id === providerId,
            },
          ]),
        ),
      ),
    );
    await runtime.registryService.refresh("test-account-change");
    if (!deliveryPaused) deliverySource.replace(await source.read());
  }
  await selectAccount(individual);
  const facade = createNodeModelSelectionFacade(runtime.registryService);
  const modelSelectionService = {
    getView: async (input?: ModelSelectionViewInput) => facade.getView(undefined, undefined, input),
    onDidChange: (listener: Parameters<typeof facade.onDidChange>[0]) => ({
      dispose: facade.onDidChange(listener),
    }),
  };
  const repo = new TaskIndexRepo();
  const projects: ProjectRepositoryContract = await repo.getProjectRepository();
  const agent = createSparkAgentService({
    // Ports created by the real Host must reserve task attribution; the old fixture missed this assembly and reported creation-unavailable before the Worker started.
    prepareSessionCreation: async (target) => {
      const prepared = projects.reserveCreatedTask({
        task: { ...target, taskId: target.sessionId },
        projectId: target.projectId,
        creationCommand: target.creationCommand,
        additionalDirectories: target.additionalDirectories,
      });
      return { sessionId: prepared.taskId, additionalDirectories: prepared.additionalDirectories };
    },
    commandResolver: () => ({
      command: process.execPath,
      args: [
        ...(options.cliNodeArgs ?? []),
        resolve("../../apps/spark-cli/packages/cli/dist/spark.cjs"),
        "app-server",
        "--stdio",
      ],
      env: {
        HOME: home,
        USERPROFILE: home,
        SPARK_DATA_BASE_DIR: home,
        SPARK_RUNTIME_ENV: "development",
        SPARK_BUILTIN_PROVIDER_CONFIG_FILE: runtimePaths.sparkBuiltinFilePath,
        SPARK_PERSONAL_PROVIDER_CONFIG_FILE: runtimePaths.personalFilePath,
      },
    }),
    modelSelectionReadinessSource: modelSelectionService,
    accountProviderConfigSource: deliverySource,
    // The test only checks the selection contract; no real account, real secret or external IM network is used.
    accountRequestAuthService: {
      resolveAccessCurrent: async () => ({
        type: "zhipu-account",
        family: "bigmodel",
        planKind: "team-coding-plan",
        productId: "product-team-a",
        organizationId: "org-team-a",
        projectId: "proj-team-a",
      }),
      // Synthetic credentials must still match the account interface's key.secret shape; a bare label is rejected at the local validation stage.
      resolveCurrent: async () => ({ apiKey: "e2e-fixture-key.synthetic-secret" }),
      assertCurrent: async () => {},
    },
    // The fixture uses only Team Plan and never reads verification config; returning null keeps Start Plan's fail-closed production semantics.
    readRequestVerificationConfig: async () => null,
  });
  const syncer = createSparkTaskIndexSyncer({ agentService: agent, taskIndexRepo: repo });
  const task = createSparkTaskServiceAdapter({
    sparkAgentService: agent,
    taskIndexRepo: repo,
    taskIndexSyncer: syncer,
  });
  return {
    home,
    repo,
    projects,
    workspacePath,
    agent,
    task,
    modelSelectionService,
    selectAccount,
    async setDeliveryPaused(paused: boolean) {
      deliveryPaused = paused;
      if (!paused) deliverySource.replace(await source.read());
    },
    async dispose() {
      syncer.disposeAll();
      await agent.disposeWorkspace({ workspacePath });
      await agent.disposeAllAndWait();
      repo.close();
      runtime.dispose();
      setDataBaseDir(previousDataDir);
    },
  };
}
