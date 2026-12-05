import {
  createLocalServices,
  getCredentialsFilePath,
  type SparkAgentCommandResolver,
} from "@spark/services/node";
import { createServerCredentialCipher } from "@spark/shared/credential-security";
import type { IChannel } from "@spark/rpc";
import {
  parseServiceAuthorityMode,
  SPARK_REMOTE_HTTP_PROXY_ENV_KEY,
  SPARK_REMOTE_NO_PROXY_ENV_KEY,
  SPARK_REMOTE_RUNTIME_NETWORK_AUTHORITY_ENV_KEY,
} from "@spark/shared";

export interface CreateStdioServicesOptions {
  topicResourceRelayChannel?: () => IChannel;
  env?: Record<string, string | undefined>;
  zcodeBuiltinProviderConfigFilePath: string;
  sparkAgentCommandResolver?: SparkAgentCommandResolver;
}

export interface RemoteAgentNetworkOptions {
  httpProxy?: string;
  noProxy?: string;
}

export function resolveRemoteAgentNetworkFromEnv(
  env: Record<string, string | undefined>,
): RemoteAgentNetworkOptions | undefined {
  if (env[SPARK_REMOTE_RUNTIME_NETWORK_AUTHORITY_ENV_KEY]?.trim() !== "1") {
    return undefined;
  }
  return {
    httpProxy: env[SPARK_REMOTE_HTTP_PROXY_ENV_KEY]?.trim() || undefined,
    noProxy: env[SPARK_REMOTE_NO_PROXY_ENV_KEY]?.trim() || undefined,
  };
}

export async function createStdioServices(options: CreateStdioServicesOptions) {
  const env = options.env ?? process.env;
  const authorityModeParseResult = parseServiceAuthorityMode(env);
  const remoteAgentNetwork = resolveRemoteAgentNetworkFromEnv(env);
  // the old stdio entry must also validate storage before publishing ready; it must not fail halfway through a sync.
  // cipher and the credential service inside createLocalServices share the same path-resolution entry.
  const credentialCipherProvider = await createServerCredentialCipher({
    filePath: getCredentialsFilePath(),
    env,
  });
  // a remote Desktop's presentation capability must enter the Services derivation chain from the authority mode the stdio entry received.
  // the test-injected resolver only observes the final command before spawn; it does not change the production default resolver.
  const services = createLocalServices({
    credentialCipherProvider,
    zcodeBuiltinProviderConfigFilePath: options.zcodeBuiltinProviderConfigFilePath,
    topicResourceRelayChannel: options.topicResourceRelayChannel,
    serviceAuthorityMode: authorityModeParseResult.mode,
    sparkAgentCommandResolver: options.sparkAgentCommandResolver,
    remoteAgentNetwork,
  });

  return {
    authorityModeParseResult,
    services,
  };
}
