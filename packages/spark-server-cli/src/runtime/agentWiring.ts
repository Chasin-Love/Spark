import { access } from "node:fs/promises";
import { join } from "node:path";

export interface BundledAgentWiring {
  SPARK_AGENT_SERVER_COMMAND: string;
  SPARK_AGENT_SERVER_ARGS_JSON: string;
}

export function createReleaseAgentWiring(
  runtimeRoot: string,
  runtimeNode: string,
  env: Record<string, string | undefined>,
): BundledAgentWiring | null {
  if (env.SPARK_AGENT_SERVER_COMMAND?.trim()) return null;
  return {
    SPARK_AGENT_SERVER_COMMAND: runtimeNode,
    SPARK_AGENT_SERVER_ARGS_JSON: JSON.stringify([
      join(runtimeRoot, "spark.cjs"),
      "app-server",
      "--stdio",
    ]),
  };
}

/**
 * inside a release package, Core is neither in the monorepo nor has an Electron runtime, so `sparkAgentProcessManager`'s
 * default resolution chain (monorepo dev -> Electron -> remote deployed binary) all misses. Inject the bundled
 * `spark.cjs` as the agent start command; env override is that chain's highest priority, so an explicitly configured
 * `SPARK_AGENT_SERVER_COMMAND` always wins, and dev mode (no spark.cjs next to the entry) is unaffected.
 */
export async function resolveBundledAgentWiring(
  entryDir: string,
  env: Record<string, string | undefined>,
): Promise<BundledAgentWiring | null> {
  if (env.SPARK_AGENT_SERVER_COMMAND?.trim()) {
    return null;
  }
  const bundlePath = join(entryDir, "spark.cjs");
  try {
    await access(bundlePath);
  } catch {
    return null;
  }
  return {
    SPARK_AGENT_SERVER_COMMAND: process.execPath,
    SPARK_AGENT_SERVER_ARGS_JSON: JSON.stringify([bundlePath, "app-server", "--stdio"]),
  };
}
