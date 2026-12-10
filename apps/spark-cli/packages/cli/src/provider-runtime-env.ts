import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  materializeSparkBuiltinProviderConfig,
  NodeSparkBuiltinProviderConfigSource,
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
  resolveSparkBuiltinCachePaths,
  resolveSparkBuiltinClientPlatform,
  SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE_ENV,
  SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV,
  SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV,
  type SparkBuiltinRefreshEvent,
} from "@spark/provider-node";
import { resolveRuntimeSparkEndpointOrigin, SPARK_VERSION } from "@spark/shared";
import type { CliEnv } from "./env.js";

export const SEA_SPARK_BUILTIN_PROVIDER_CONFIG_ASSET_KEY = "forge-provider/forge-builtin.json";

export function createCliProviderRefreshReporter(
  stderr: Pick<NodeJS.WriteStream, "write"> = process.stderr,
) {
  return {
    onBuiltinRefreshError(error: unknown) {
      stderr.write(
        `Spark Built-in 刷新失败: ${error instanceof Error ? error.message : "unknown error"}\n`,
      );
    },
    onBuiltinRefreshResult(event: SparkBuiltinRefreshEvent) {
      // The TTL check is not a production event; only successful updates are recorded by default; CDN URL query parameters or content must not be output.
      if (event.result === "updated" || process.env.NODE_ENV !== "production") {
        stderr.write(
          `Spark Built-in ${event.result}${event.reason ? ` (${event.reason})` : ""}${event.revision === undefined ? "" : ` revision=${event.revision} source=CDN`}\n`,
        );
      }
    },
  };
}

type SeaProviderConfigAssets = Pick<typeof import("node:sea"), "getAsset" | "isSea">;

interface PrepareCliProviderRuntimeEnvOptions {
  readonly argv: readonly string[];
  readonly env: CliEnv;
  readonly dataBaseDir?: string;
  readonly entrypoint?: string;
  readonly sea?: SeaProviderConfigAssets;
  readonly appVersion?: string;
  readonly platform?: string;
}

/** Locates the Provider Config of the same Environment for a CLI Entry running Core or writing model selections. */
export async function prepareCliProviderRuntimeEnv(
  options: PrepareCliProviderRuntimeEnvOptions,
): Promise<Record<string, string>> {
  if (!requiresProviderRuntime(options.argv)) return {};

  const explicitSparkBuiltin = options.env[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]?.trim();
  const explicitPersonal = options.env[SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]?.trim();
  const dataBaseDir = options.dataBaseDir ?? options.env.SPARK_DATA_BASE_DIR?.trim() ?? homedir();
  if (explicitSparkBuiltin && explicitPersonal) {
    return {
      [SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]: explicitSparkBuiltin,
      [SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]: explicitPersonal,
    };
  }

  const sparkBuiltinFilePath =
    explicitSparkBuiltin ??
    (await resolveBundledSparkBuiltinProviderConfig({
      dataBaseDir,
      entrypoint: options.entrypoint ?? process.argv[1],
      sea: options.sea ?? getSeaProviderConfigAssets(),
    }));
  const personalFilePath =
    explicitPersonal ?? join(dataBaseDir, ".spark", "v2", PERSONAL_PROVIDER_CONFIG_FILE_NAME);
  const appVersion = options.appVersion ?? SPARK_VERSION;
  const platform = options.platform ?? resolveSparkBuiltinClientPlatform();
  const sparkEndpointOrigin = resolveRuntimeSparkEndpointOrigin(options.env);
  const cachePaths = resolveSparkBuiltinCachePaths({
    environmentConfigRoot: join(dataBaseDir, ".spark", "v2"),
    platform,
    appVersion,
    sparkEndpointOrigin,
  });
  const source = new NodeSparkBuiltinProviderConfigSource({
    bundledFilePath: sparkBuiltinFilePath,
    activeFilePath: cachePaths.activeFilePath,
    watch: false,
  });
  // The entry only prepares resources and paths; downloads are held and cancelled by the long-lifecycle Prompt/TUI Runtime.
  try {
    await source.read();
  } finally {
    source.dispose();
  }

  // #75: with vendor refresh off (the default), a copy a vendor download left in the cache must
  // not outrank the program's own bundled list. Only the opt-in uses the cache path.
  // (same switch as bootstrap/src/app/builtin-remote-refresh-optin.ts)
  const optIn = options.env.SPARK_BUILTIN_REMOTE_REFRESH?.trim().toLowerCase();
  const useCache = optIn === "1" || optIn === "true" || optIn === "yes" || optIn === "on";
  return {
    [SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]: useCache ? cachePaths.activeFilePath : sparkBuiltinFilePath,
    [SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE_ENV]: sparkBuiltinFilePath,
    [SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]: personalFilePath,
  };
}

function requiresProviderRuntime(argv: readonly string[]): boolean {
  if (argv.some((arg) => arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v")) {
    return false;
  }
  if (
    argv.some(
      (arg) =>
        arg === "--prompt" ||
        arg.startsWith("--prompt=") ||
        arg === "--target" ||
        arg.startsWith("--target="),
    )
  ) {
    return true;
  }

  const command = argv[0];
  if (command === undefined || command.startsWith("-")) return true;
  return (
    command === "tui" ||
    command === "app-server" ||
    command === "agent-server" ||
    command === "login" ||
    command === "logout"
  );
}

async function resolveBundledSparkBuiltinProviderConfig(input: {
  readonly dataBaseDir: string;
  readonly entrypoint: string | undefined;
  readonly sea: SeaProviderConfigAssets | undefined;
}): Promise<string> {
  if (input.sea?.isSea()) {
    const content = input.sea.getAsset(SEA_SPARK_BUILTIN_PROVIDER_CONFIG_ASSET_KEY, "utf8");
    return materializeSparkBuiltinProviderConfig({
      environmentConfigRoot: join(input.dataBaseDir, ".spark", "v2"),
      content,
    });
  }

  const entrypoint = input.entrypoint?.trim();
  if (!entrypoint) throw new Error("无法定位 CLI Spark Built-in Provider Config：缺少入口路径");
  // A global bin can be a symlink; bundled config must be located relative to the real entry.
  const entryDirectory = dirname(realpathSync(resolve(entrypoint)));
  const candidates = [
    join(entryDirectory, "provider", "forge-builtin.json"),
    resolve(entryDirectory, "../../../../../config/provider/forge-builtin.json"),
  ];
  const candidate = candidates.find((filePath) => existsSync(filePath));
  if (candidate) return candidate;
  throw new Error(`无法定位 CLI Spark Built-in Provider Config：${candidates.join(", ")}`);
}

function getSeaProviderConfigAssets(): SeaProviderConfigAssets | undefined {
  const getBuiltinModule = process.getBuiltinModule as
    | ((id: "node:sea") => typeof import("node:sea"))
    | undefined;
  return getBuiltinModule?.("node:sea");
}
