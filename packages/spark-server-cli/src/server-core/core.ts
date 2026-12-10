import { hostname } from "node:os";
import {
  createLegacyServerCredentialCipher,
  resolveServerCredentialFile,
  SPARK_CREDENTIALS_FILE_ENV,
} from "@spark/shared/credential-security";
import {
  createServerHostServices,
  disposeServiceResourcesAndWait,
  materializeSparkBuiltinProviderConfig,
  getAppConfigDir,
  getCredentialsFilePath,
  SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV,
  createTopicResourcePeers,
} from "@spark/services/node";
import { ISparkAgentService } from "@spark/services";
import { SPARK_APP_VERSION_ENV, SPARK_VERSION } from "@spark/shared";
import { createCoreHttpServer } from "./http.js";
import { createIngressToken } from "./ingressToken.js";
import { installParentDisconnectHandler } from "./parentDisconnect.js";
import { resolveCoreServerId } from "./serverIdentity.js";
import { createTaskActivityTracker } from "./taskActivityTracker.js";
import {
  CORE_HEARTBEAT_INTERVAL_MS,
  SERVER_CREDENTIAL_FORMAT,
  SERVER_CREDENTIAL_FORMAT_ENV,
} from "../contracts.js";
import { resolveServerLayout } from "../runtime/paths.js";

declare const __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__: string | undefined;

export async function runServerCore(generation: number): Promise<void> {
  // Bug cause: the Agent's model request headers read the App version from SPARK_APP_VERSION, falling back to the CLI package version
  // (0.17.0) when missing. Locally it is injected by Desktop main; remote Core is spawned via SSH/WSL/Docker exec -> Supervisor fork,
  // and the whole chain lacks this env, so remote requests reported 0.17.0 (gateways that gate by client version reject). Upgrades have the old Supervisor
  // spawn the new release's Core, so only Core can write its own compile-time version, inherited when the Agent spawns.
  process.env[SPARK_APP_VERSION_ENV] = SPARK_VERSION;
  let shutdown: ((reason: string) => Promise<void>) | undefined;
  let parentDisconnected = false;
  let disposeParentDisconnectHandler = (): void => undefined;
  disposeParentDisconnectHandler = installParentDisconnectHandler(() => {
    if (shutdown) void shutdown("parent-disconnected");
    else parentDisconnected = true;
  });
  const layout = resolveServerLayout(process.env.SPARK_SERVER_ROOT?.trim());
  // Bug cause (ZCT-2120452663971209216): after the shared library was pinned as a system library by the co-located Desktop, Core could not read its key.
  // the prepare command had already created Server's own library by then; Core only reads that fact and writes or clears the
  // process environment before any credential reader/writer is created, so the credential service, compat cipher and spawned Agents inside Core all point at the same file.
  const credentialsFile = await resolveServerCredentialFile({
    sharedFilePath: layout.sharedCredentialsFile,
    serverFilePath: layout.serverCredentialsFile,
  });
  if (credentialsFile === layout.serverCredentialsFile) {
    process.env[SPARK_CREDENTIALS_FILE_ENV] = credentialsFile;
  } else {
    delete process.env[SPARK_CREDENTIALS_FILE_ENV];
  }
  const topicResourcePeers = createTopicResourcePeers();
  const explicitSparkBuiltinProviderConfigFilePath =
    process.env[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]?.trim();
  // the Built-in Config materializes into the owning Environment's config root (~/.spark/v2), not the release's own runtime directory:
  // the release directory is immutable, and on a same-releaseId reinstall assertExistingReleaseMatches recomputes the whole tree's
  // content hash - extra materialized files would fail the check.
  const forgeBuiltinProviderConfigFilePath = explicitSparkBuiltinProviderConfigFilePath
    ? explicitSparkBuiltinProviderConfigFilePath
    : typeof __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__ === "string"
      ? await materializeSparkBuiltinProviderConfig({
          environmentConfigRoot: getAppConfigDir(),
          content: __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__,
        })
      : undefined;
  if (!forgeBuiltinProviderConfigFilePath) {
    throw new Error(
      `This build has no embedded Built-in Provider Config, and ${SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV} is not set`,
    );
  }
  const sourceServerId = (await resolveCoreServerId()) ?? hostname() ?? "forge-server";
  // the old Supervisor rolls back on its own, so the candidate Core must keep the old format readable until the owner generation changes.
  const legacyUpdateOwner =
    process.env[SERVER_CREDENTIAL_FORMAT_ENV] !== String(SERVER_CREDENTIAL_FORMAT);
  const credentialCipherProvider = legacyUpdateOwner
    ? await createLegacyServerCredentialCipher({ filePath: getCredentialsFilePath() })
    : undefined;
  const { services, workspaceIdentityMapper, migrationFailedPathCount } =
    await createServerHostServices({
      sourceServerId,
      forgeBuiltinProviderConfigFilePath,
      providerProvisioningTargetEnabled: true,
      credentialCipherProvider,
      topicResourceRelayChannel: (request) => topicResourcePeers.getChannel(request),
    });
  const taskActivityTracker = createTaskActivityTracker(services.getOptional(ISparkAgentService));
  const ingressToken = await createIngressToken(layout);
  const http = await createCoreHttpServer(services, {
    serverId: sourceServerId,
    ingressToken,
    migrationFailedPathCount,
    workspaceIdentityMapper,
    topicResourcePeers,
  });
  const send = (message: unknown): Promise<void> => {
    if (typeof process.send !== "function" || process.connected === false) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        process.send?.(message, () => resolve());
      } catch {
        // the last lifecycle message after the parent disconnects must not block resource release.
        resolve();
      }
    });
  };
  // ready.version's semantics is the Core version; the Node runtime version constant
  // (22.16.0) must not be sent by mistake, or consumers would read a wrong value.
  await send({
    type: "ready",
    host: http.host,
    port: http.port,
    version: SPARK_VERSION,
    ...(process.env.SPARK_SERVER_RELEASE_ID?.trim()
      ? { releaseId: process.env.SPARK_SERVER_RELEASE_ID.trim() }
      : {}),
    generation,
  });
  let shutdownStarted = false;
  let lastRunningTaskCount = taskActivityTracker.readRunningTaskCount();
  const activitySubscription = taskActivityTracker.onDidChangeRunningTaskCount(
    (runningTaskCount) => {
      lastRunningTaskCount = runningTaskCount;
      void send({
        type: "task-activity",
        runningTasks: taskActivityTracker.readRunningTasks(),
        runningTaskCount,
      });
    },
  );
  let heartbeatInFlight: Promise<void> | undefined;
  const heartbeat = setInterval(() => {
    if (heartbeatInFlight) return;
    heartbeatInFlight = Promise.resolve(taskActivityTracker.readRunningTaskCount())
      .then((runningTaskCount) => {
        if (runningTaskCount !== lastRunningTaskCount) {
          lastRunningTaskCount = runningTaskCount;
          void send({
            type: "task-activity",
            runningTasks: taskActivityTracker.readRunningTasks(),
            runningTaskCount,
          });
        }
        void send({
          type: "heartbeat",
          runningTasks: taskActivityTracker.readRunningTasks(),
          at: Date.now(),
          runningTaskCount,
        });
      })
      .catch(() => {
        void send({
          type: "heartbeat",
          runningTasks: taskActivityTracker.readRunningTasks(),
          at: Date.now(),
          runningTaskCount: lastRunningTaskCount,
        });
      })
      .finally(() => {
        heartbeatInFlight = undefined;
      });
  }, CORE_HEARTBEAT_INTERVAL_MS);
  shutdown = async (reason: string): Promise<void> => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    disposeParentDisconnectHandler();
    clearInterval(heartbeat);
    activitySubscription.dispose();
    taskActivityTracker.dispose();
    await http.close().catch(() => undefined);
    await disposeServiceResourcesAndWait(services).catch(() => undefined);
    await send({ type: "shutdown-ack" });
    await send({ type: "exit", reason });
    try {
      process.disconnect?.();
    } catch {
      // with the parent already disconnected, disconnect may report IPC_CHANNEL_CLOSED; it does not affect exiting after resources are released.
    }
    // setting exitCode alone cannot close event loops still held by Agent/SQLite etc.; Supervisor's bounded stop
    // would wait to timeout over it. Exit explicitly after resources are released, ensuring stop/restart/uninstall truly settle.
    process.exit(0);
  };
  if (parentDisconnected) void shutdown("parent-disconnected");
  process.on("message", (message: unknown) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "command" in message &&
      message.command === "shutdown"
    ) {
      void shutdown("requested");
    }
  });
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}
