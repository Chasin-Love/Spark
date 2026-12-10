import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SPARK_PLUGIN_HOST_COMMAND } from "@spark/contracts/plugins";
import {
  getCapturedSparkCuaBrokerCredentials,
  SPARK_CUA_BROKER_SOCKET_ENV_KEY,
  SPARK_CUA_NODE_REPL_HOST_ENV_KEY,
} from "@spark/shared/runtime-env";
import { SPARK_CUA_OFFICIAL_PLUGIN_ID, SPARK_PLUGIN_ID_ENV_KEY } from "@spark/shared/mcp";
import type { RunContext } from "@spark/shared-types";

const HOST_USAGE = `${SPARK_PLUGIN_HOST_COMMAND} <server-path> [-- <server-arg>...]`;

type HostedPluginModule = {
  main?: unknown;
};

export function isPluginHostInvocation(argv: readonly string[]): boolean {
  return argv[0] === SPARK_PLUGIN_HOST_COMMAND;
}

// __forge-plugin-host runs the MCP server (server.js) of the official plugin in the agent child process.
// applyCliRuntimeEnvSanitization of the CLI entry main.ts first strips the broker token from process.env into
// an in-process capture; so this is the last host boundary for restoring the bearer token. The capture itself only proves some
// Agent process once received Helper credentials; it cannot prove the server currently passed in is the official forge-cua:
// restoring the token to any server path merely because a capture exists would let a third-party/replaced plugin obtain the TCC
// capability of the CUA broker. The plugin id authoritatively written by the resolver, the complete captured credential set,
// and the canonical broker socket must all be verified; any mismatch rejects before import, avoiding exposing the token after loading an untrusted module.
export async function runPluginHostCommand(ctx: RunContext, argv: string[]): Promise<number> {
  if (argv.length < 1) {
    ctx.stderr.write(`Usage: ${HOST_USAGE}\n`);
    return 1;
  }

  const [rawServerPath, ...serverArgs] = argv;

  try {
    if (rawServerPath === undefined) {
      throw new Error("Plugin server path is required.");
    }

    const serverPath = resolve(rawServerPath);
    if (!existsSync(serverPath)) {
      throw new Error("Plugin server file does not exist.");
    }
    const capturedBrokerCredentials = getCapturedSparkCuaBrokerCredentials();
    assertCapturedBrokerLaunchIsAuthorized(capturedBrokerCredentials);
    const module = (await import(pathToFileURL(serverPath).href)) as HostedPluginModule;
    if (typeof module.main !== "function") {
      throw new Error("Plugin server does not export main().");
    }

    const originalArgv = process.argv;
    const originalBrokerSocket = process.env[SPARK_CUA_BROKER_SOCKET_ENV_KEY];
    // The shared node_repl restores the same credential set to the environment, read by the broker bridge; the old standalone CUA
    // The MCP no longer owns the execution entry.
    process.argv = [process.execPath, serverPath, ...serverArgs];
    if (capturedBrokerCredentials.socket && process.env[SPARK_CUA_NODE_REPL_HOST_ENV_KEY] === "1") {
      process.env[SPARK_CUA_BROKER_SOCKET_ENV_KEY] = capturedBrokerCredentials.socket;
    }
    try {
      await module.main();
    } finally {
      process.argv = originalArgv;
      if (originalBrokerSocket === undefined) {
        delete process.env[SPARK_CUA_BROKER_SOCKET_ENV_KEY];
      } else {
        process.env[SPARK_CUA_BROKER_SOCKET_ENV_KEY] = originalBrokerSocket;
      }
    }

    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`Plugin host failed: ${message}\n`);
    return 1;
  }
}

type CapturedBrokerCredentials = ReturnType<typeof getCapturedSparkCuaBrokerCredentials>;

function assertCapturedBrokerLaunchIsAuthorized(credentials: CapturedBrokerCredentials): void {
  const hasCapturedCredentials = Boolean(credentials.socket || credentials.pluginAuthority);
  if (!hasCapturedCredentials) return;

  const pluginId = process.env[SPARK_PLUGIN_ID_ENV_KEY]?.trim().toLowerCase();
  // There is no token in the credential set anymore: the broker moved to identity mode on all platforms (the Helper arbitrates connections by peer code signature);
  // CapturedCuaBrokerCredentials of shared/runtimeEnv.ts only has socket + pluginAuthority
  // (+ refreshMarker). This must no longer read `credentials.token`; the token has been removed from the credential set,
  // and leftover readers can only be found by the CLI-own typecheck (the root `pnpm typecheck` does not cover apps/spark-cli).
  // socket + pluginAuthority must come in pairs (authority is the provenance
  // random number bootstrap writes into the node_repl config, by which core recognizes the official server); the capture side only snapshots when paired - a half set is cleared and fail-closed.
  // Validation cannot require a full token either - identity-mode credentials have no token, and strict checking would make the node_repl host exit at startup
  // ("connection closed during the server/discover probe"), leaving an empty tool surface.
  if (
    credentials.socket === undefined ||
    credentials.pluginAuthority === undefined ||
    pluginId !== SPARK_CUA_OFFICIAL_PLUGIN_ID ||
    process.env[SPARK_CUA_NODE_REPL_HOST_ENV_KEY] !== "1"
  ) {
    throw new Error(
      "Captured Spark CUA broker credentials may only launch the trusted shared node_repl host",
    );
  }
}
