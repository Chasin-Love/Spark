import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve as resolvePath } from "node:path";
import { SPARK_AGENT_RUNTIME, sanitizeSparkRuntimeEnvInPlace } from "@spark/shared";
import { getDataBaseDir, getProviderWorkspaceConfigDir } from "../paths.js";
import { buildRuntimeProcessEnvPatch } from "./runtimeCommandEnv.js";

const SPARK_AGENT_WORKDIR_ENV = "SPARK_AGENT_WORKDIR";

/** Returns the in-app dedicated config directory path of provider + workspace */
export function resolveProviderConfigDir(
  _legacyProvider: string,
  _workspacePath: string,
  _workspaceIdentity?: string,
): string {
  return getProviderWorkspaceConfigDir();
}

/** Builds a clean Node.js environment, removing Electron/GPU related variables */
export function buildCleanEnv(
  provider: string,
  _configDir: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!value) continue;
    // Filter out Electron-specific and GPU-related environment variables
    if (key.startsWith("ELECTRON_")) continue;
    if (key.startsWith("ORIGINAL_XDG_")) continue;
    if (key === "NODE_OPTIONS") continue;
    // Bugfix: on Windows, git bash / WSL environments inject SHELL=/usr/bin/bash into process.env,
    // and the agent runtime on Windows uses SHELL to start child processes (stdio MCP servers),
    // passing an invalid POSIX shell path makes all stdio MCP starts fail.
    // SHELL cannot simply be deleted, otherwise the agent cannot find a shell and MCP connections fail too.
    // Here the invalid POSIX path is replaced with the Windows native shell (ComSpec first, falling back to cmd.exe).
    if (key === "SHELL" && process.platform === "win32") {
      const winShell = process.env.ComSpec || "cmd.exe";
      env.SHELL = winShell;
      continue;
    }
    if (key === "GOOGLE_API_KEY") continue;
    env[key] = value;
  }
  // Fix reason: provider/agent runtime child processes must not inherit NODE_ENV, proxy or certificate variables from the shell by default.
  // These runtime inputs must come from explicit SPARK_* config or the app settings page, to avoid the user's environment polluting model requests and tool child processes.
  sanitizeSparkRuntimeEnvInPlace(env);
  // Bugfix: Windows environment variable names are case-insensitive, but ordinary JS objects are case-sensitive.
  // When process.env is enumerated, PATH usually appears as "Path" (title case),
  // and after copying to an ordinary object, the downstream buildRuntimeProcessEnvPatch looking up "PATH" (all caps) gets undefined,
  // so it creates a PATH entry containing only tool paths, and at child process initialization "PATH" overrides "Path",
  // finally the agent and its child processes lose the whole system PATH and cannot find system commands such as git / node / cmd.
  // Here Path -> PATH is unified, ensuring later code uses a consistent all-caps key.
  if (process.platform === "win32") {
    const nonCanonicalPathKey = Object.keys(env).find(
      (k) => k.toUpperCase() === "PATH" && k !== "PATH",
    );
    if (nonCanonicalPathKey && env[nonCanonicalPathKey]) {
      env.PATH = env[nonCanonicalPathKey]!;
      delete env[nonCanonicalPathKey];
    }
  }
  if (provider === "glm") {
    const glmHome = getDataBaseDir();
    // Bugfix: the GLM agent writes config/session artifacts to ~/.spark/cli under dataBaseDir.
    // Here the child process HOME is uniformly switched to dataBaseDir, ensuring the "write directory" and the "runtime read directory" are always consistent.
    env.HOME = glmHome;
    if (process.platform === "win32") {
      env.USERPROFILE = glmHome;
    }
  }
  Object.assign(env, buildRuntimeProcessEnvPatch(env));
  if (extra) Object.assign(env, extra);
  return env;
}

const packagedResourcesPath =
  typeof (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath === "string"
    ? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    : null;

function resolveExistingPath(candidates: Array<string | null | undefined>): string | null {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolvePlatformScopedBundledAgentRoots(moduleDir?: string): Array<string | null> {
  const platformKey = `${process.platform}-${process.arch}`;
  return [
    resolvePath(process.cwd(), "bundled-agents", platformKey),
    resolvePath(process.cwd(), "packages", "desktop", "bundled-agents", platformKey),
    // dev:web is started with pnpm --filter @spark/server dev, and the cwd lands in packages/server.
    // Spark Agent resources may be located in the desktop package or bundled-agents/<platform> at the repo root.
    // Here all platform-specific directory candidates in the repo are filled in uniformly, and desktop/web/server share one resolution chain.
    resolvePath(process.cwd(), "..", "desktop", "bundled-agents", platformKey),
    moduleDir ? resolvePath(moduleDir, "..", "..", "desktop", "bundled-agents", platformKey) : null,
    moduleDir ? resolvePath(moduleDir, "..", "..", "bundled-agents", platformKey) : null,
  ];
}

function resolveLegacyBundledResourceRoots(moduleDir?: string): Array<string | null> {
  return [
    resolvePath(process.cwd(), "bundled-resources"),
    resolvePath(process.cwd(), "packages", "desktop", "bundled-resources"),
    resolvePath(process.cwd(), "..", "desktop", "bundled-resources"),
    moduleDir ? resolvePath(moduleDir, "..", "..", "desktop", "bundled-resources") : null,
    moduleDir ? resolvePath(moduleDir, "..", "..", "bundled-resources") : null,
  ];
}

export function findSparkAgentRuntimeBinary(): string | null {
  const runtime = SPARK_AGENT_RUNTIME;
  const entrySegments = runtime.resolveEntrySegments(process.platform);
  const resourceSegments = [runtime.bundledResourceDir, ...entrySegments];
  const envPath = process.env[runtime.binaryEnvVar];
  if (envPath && existsSync(envPath)) {
    return envPath;
  }

  // import.meta.dirname is undefined in the packaged CJS bundle (forge-server.cjs),
  // and passing it directly to resolvePath would report the "paths[0]" argument must be of type string.
  // A null guard is done here, and the corresponding candidate path is built only when import.meta.dirname exists.
  const moduleDir: string | undefined = import.meta.dirname;
  const platformScopedRoots = resolvePlatformScopedBundledAgentRoots(moduleDir);
  const legacyRoots = resolveLegacyBundledResourceRoots(moduleDir);

  const candidates = [
    packagedResourcesPath ? resolvePath(packagedResourcesPath, ...resourceSegments) : null,
    resolvePath(homedir(), ".spark", "server", "agents", ...resourceSegments),
    ...platformScopedRoots.map((root) =>
      root ? resolvePath(root, runtime.bundledResourceDir, ...entrySegments) : null,
    ),
    ...legacyRoots.map((root) => (root ? resolvePath(root, ...resourceSegments) : null)),
  ];
  return resolveExistingPath(candidates);
}

/**
 * Finds the agent's JS bundle (resources/glm/spark.cjs).
 * In the desktop packaged state this bundle is executed directly with the app's built-in Electron Node runtime, and no separate Node binary is shipped in the package any more.
 * The candidate directories are fully parallel to findSparkAgentRuntimeBinary, only with the entry replaced by the platform-independent nodeBundleEntryFile.
 * GLM_BINARY_PATH is not looked up -- that env points to a native binary, with different semantics.
 */
export function findSparkAgentRuntimeNodeBundle(): string | null {
  const runtime = SPARK_AGENT_RUNTIME;
  const entrySegments = runtime.resolveNodeBundleSegments();
  const resourceSegments = [runtime.bundledResourceDir, ...entrySegments];

  // Consistent with findSparkAgentRuntimeBinary, import.meta.dirname is undefined in the packaged CJS bundle,
  // and a null guard is done here before building the in-repo candidate paths.
  const moduleDir: string | undefined = import.meta.dirname;
  const platformScopedRoots = resolvePlatformScopedBundledAgentRoots(moduleDir);
  const legacyRoots = resolveLegacyBundledResourceRoots(moduleDir);

  const candidates = [
    packagedResourcesPath ? resolvePath(packagedResourcesPath, ...resourceSegments) : null,
    resolvePath(homedir(), ".spark", "server", "agents", ...resourceSegments),
    ...platformScopedRoots.map((root) =>
      root ? resolvePath(root, runtime.bundledResourceDir, ...entrySegments) : null,
    ),
    ...legacyRoots.map((root) => (root ? resolvePath(root, ...resourceSegments) : null)),
  ];
  return resolveExistingPath(candidates);
}

/** Finds the corresponding binary path by provider */
export function findBinary(provider: string): string | null {
  if (provider !== "glm") {
    return null;
  }
  // GLM dev state: discovered through SPARK_AGENT_WORKDIR or an adjacent directory, returning the source entry path as the "binary"
  const devEntry = findGlmDevEntry();
  if (devEntry) {
    return devEntry.agentPath;
  }
  return findSparkAgentRuntimeBinary();
}

/**
 * GLM dev-state source entry discovery.
 * SPARK_AGENT_WORKDIR is read first.
 * When not set, look for forge-cli / glm in directories adjacent to the cwd.
 */
interface GlmDevEntry {
  workdir: string;
  entryArg: string;
  agentPath: string;
}

function resolveGlmDevEntry(workdir: string): GlmDevEntry | null {
  const candidates = [
    ["packages", "cli", "src", "main.ts"],
    ["src", "cli.ts"],
  ];
  for (const segments of candidates) {
    const agentPath = resolvePath(workdir, ...segments);
    if (existsSync(agentPath)) {
      return {
        workdir,
        entryArg: segments.join("/"),
        agentPath,
      };
    }
  }
  return null;
}

function findGlmDevEntry(): GlmDevEntry | null {
  const workdir = process.env[SPARK_AGENT_WORKDIR_ENV];
  if (workdir) {
    const entry = resolveGlmDevEntry(workdir);
    if (entry) {
      return entry;
    }
  }
  // Bugfix: the cwd of the desktop dev process is packages/desktop, and the old logic checked only the cwd's parent,
  // so it would wrongly find packages/forge-cli instead of ../forge-cli next to the repo. Here the repo root is first located upward,
  // and then the local GLM source is discovered by "directories adjacent to the repo", while keeping the cwd-adjacent directories as a non-monorepo fallback.
  const repoRoot = findWorkspaceRoot(process.cwd());
  const anchorDirs = [repoRoot, process.cwd()].filter((anchor): anchor is string =>
    Boolean(anchor),
  );
  // A historical R&D directory would unexpectedly preempt the release entry; custom directories are uniformly specified explicitly by SPARK_AGENT_WORKDIR.
  const candidates = ["forge-cli", "glm"];
  const seen = new Set<string>();
  for (const anchorDir of anchorDirs) {
    for (const name of candidates) {
      const candidate = resolvePath(anchorDir, "..", name);
      if (seen.has(candidate)) {
        continue;
      }
      seen.add(candidate);
      const entry = resolveGlmDevEntry(candidate);
      if (entry) {
        return entry;
      }
    }
  }
  return null;
}

function findWorkspaceRoot(startDir: string): string | null {
  let current = resolvePath(startDir);
  while (true) {
    if (existsSync(resolvePath(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}
