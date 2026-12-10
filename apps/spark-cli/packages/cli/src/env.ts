import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { applyLegacyCompat } from "./legacy-compat.js";
import {
  SPARK_RUNTIME_ENV_KEY,
  buildSparkToolEnvPassthroughEnv,
  mintStandaloneSparkCuaBrokerCredentials,
  normalizeSparkRuntimeEnv,
  sanitizeSparkRuntimeEnv,
  sanitizeSparkRuntimeEnvInPlace,
  type SparkRuntimeEnv,
} from "@spark/shared/runtime-env";

export type CliEnv = Record<string, string | undefined>;

export type DotenvLoadResult = {
  error?: Error;
  keys: string[];
  loaded: boolean;
  path?: string;
};

export type LoadCliDotenvOptions = {
  cwd?: string;
  env?: CliEnv;
};

export function prepareCliRuntimeEnv(
  env: CliEnv = process.env,
  argv: readonly string[] = process.argv,
): CliEnv {
  const prepared = {
    ...sanitizeSparkRuntimeEnv(env),
    ...buildSparkToolEnvPassthroughEnv(env),
  };
  applyCliRuntimeEnvDefaults(prepared, argv);
  return prepared;
}

export function applyCliRuntimeEnvSanitization(
  env: CliEnv,
  argv: readonly string[] = process.argv,
): void {
  const toolEnvPassthrough = buildSparkToolEnvPassthroughEnv(env);
  sanitizeSparkRuntimeEnvInPlace(env);
  Object.assign(env, toolEnvPassthrough);
  applyCliRuntimeEnvDefaults(env, argv);
}

const STANDALONE_CUA_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set(["darwin", "win32"]);

/** Rules in docs/design/v2/cua-standalone-in-process-broker.md, form determination. */
export function mintStandaloneCuaCredentialsIfEligible(input: {
  isProtocol: boolean;
  isPluginHost: boolean;
  platform: NodeJS.Platform;
}): boolean {
  if (input.isProtocol || input.isPluginHost) return false;
  if (!STANDALONE_CUA_PLATFORMS.has(input.platform)) return false;
  return mintStandaloneSparkCuaBrokerCredentials();
}

export const findDotenv = (startDir: string): string | undefined => {
  let current = resolve(startDir);
  const root = parse(current).root;

  while (true) {
    const candidate = resolve(current, ".env");
    // The user may use .env as a directory (like ~/.env/modelscope).
    // existsSync only checks existence, not file/directory; isFile must be checked explicitly to keep loadDotenv from erroring.
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }

    if (current === root) {
      return undefined;
    }

    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
};

export const loadCliDotenv = (options: LoadCliDotenvOptions = {}): DotenvLoadResult => {
  const env = options.env ?? process.env;
  const dotenvPath = findDotenv(options.cwd ?? process.cwd());

  if (!dotenvPath) {
    return {
      keys: [],
      loaded: false,
    };
  }

  // The build used to inline .env values into dist. Loading at the CLI boundary
  // keeps secrets runtime-scoped and lets users rotate .env without rebuilding.
  const result = loadDotenv({
    override: false,
    path: dotenvPath,
    processEnv: env,
    quiet: true,
  });

  if (result.error) {
    return {
      error: result.error,
      keys: [],
      loaded: false,
      path: dotenvPath,
    };
  }

  return {
    keys: Object.keys(result.parsed ?? {}),
    loaded: true,
    path: dotenvPath,
  };
};

export function shouldLoadCliDotenvForProtocolServer(env: CliEnv): boolean {
  return resolveCliRuntimeEnv(env, process.argv) === "development";
}

function applyCliRuntimeEnvDefaults(env: CliEnv, argv: readonly string[]): void {
  for (const note of applyLegacyCompat(env, homedir()).notes) process.stderr.write(`${note}\n`);
  env[SPARK_RUNTIME_ENV_KEY] = resolveCliRuntimeEnv(env, argv);
  applyBetaStorageDefault(env, argv);
}

function resolveCliRuntimeEnv(env: CliEnv, argv: readonly string[]): SparkRuntimeEnv {
  const explicit = normalizeSparkRuntimeEnv(env[SPARK_RUNTIME_ENV_KEY]);
  if (explicit) {
    return explicit;
  }

  // The CLI runtime no longer reads NODE_ENV. The source tsx entry still means the local dev form,
  // but that judgment comes from the entry path, not from NODE_ENV in the user shell.
  const entrypoint = (argv[1] ?? "").replace(/\\/g, "/");
  return entrypoint.endsWith(".ts") && entrypoint.includes("packages/cli/src")
    ? "development"
    : "production";
}

function applyBetaStorageDefault(env: CliEnv, argv: readonly string[]): void {
  if (env.SPARK_STORAGE_DIR?.trim()) return;
  const explicitBeta = env.SPARK_BETA === "1" || env.SPARK_ENV === "beta";
  const invokedAsBeta = argv.some((arg) => /(^|[/\\])forge-beta(?:$|\.)/u.test(arg));
  if (!explicitBeta && !invokedAsBeta) return;
  env.SPARK_STORAGE_DIR = join(homedir(), ".forge-beta");
}
