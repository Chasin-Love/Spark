import {
  createServerHostServices,
  createTopicResourcePeers,
  getAppConfigDir,
} from "@spark/services/node";
import {
  materializeBundledSparkBuiltinProviderConfig,
  readBundledSparkBuiltinProviderConfig,
} from "./bundledSparkBuiltinProviderConfig.js";
import { createHttpServer, resolveHttpServerId } from "./http.js";

async function main(): Promise<void> {
  const forgeBuiltinProviderConfigFilePath = await materializeBundledSparkBuiltinProviderConfig({
    environmentConfigRoot: getAppConfigDir(),
    content: readBundledSparkBuiltinProviderConfig(),
  });
  const port = Number(process.env["PORT"]) || 3030;
  // v57 (local first): with no host set, listen on this machine only. Before, the server bound every network interface
  // (Node's default) while the log said "localhost". Set SPARK_SERVER_HOST=0.0.0.0 to share it on purpose, ideally with SPARK_SERVER_AUTH_TOKEN.
  const host = process.env["SPARK_SERVER_HOST"]?.trim() || process.env["HOST"]?.trim() || "127.0.0.1";
  const staticRoot = process.env["SPARK_WEB_STATIC_ROOT"]?.trim() || undefined;
  const authToken = process.env["SPARK_SERVER_AUTH_TOKEN"]?.trim() || undefined;
  const topicResourcePeers = createTopicResourcePeers();
  const serverId = resolveHttpServerId();
  const { services, workspaceIdentityMapper, migrationFailedPathCount } =
    await createServerHostServices({
      topicResourceRelayChannel: (request) => topicResourcePeers.getChannel(request),
      sourceServerId: serverId,
      forgeBuiltinProviderConfigFilePath,
      providerProvisioningTargetEnabled: Boolean(authToken),
    });

  createHttpServer(services, port, {
    serverId,
    workspaceIdentityMapper,
    migrationFailedPathCount,
    virtualProjects: true,
    topicResourcePeers,
    ...(host ? { host } : {}),
    ...(staticRoot ? { staticRoot, spaFallback: true } : {}),
    ...(authToken ? { authToken, authRequired: true } : {}),
  });
}

void main().catch((error: unknown) => {
  console.error("[forge-server:http] startup failed", error);
  process.exitCode = 1;
});
