// Staging action for the Agent bundle: put apps/spark-cli/packages/cli/dist/spark.cjs into
// bundled-agents/<platform>/glm, and write meta.
//
// dev and packaging **must** use the same staging implementation.
// It is not enough that only the packaging chain (prepare-agent-node-bundle.mjs) stages it; the dev chain
// (scripts/build-desktop-agent-cli.mjs) does not; and when dev is unpackaged the agent binary is
// resolved by resolveBundledSparkAgentBinaryPath() in desktopRuntimeEnv.ts, whose candidates are **only**
// bundled-agents/, with no cli/dist/. So dev kept running the copy left by the last packaging -
// measured stale for 3 days, any agent CLI-side change silently did not take effect in dev, and when debugging, "the change did not take effect" would be
// misjudged as "the code did not work". Both sides share this one copy, so dev and packaging can no longer drift apart separately.
import { stageCredentialKeyring } from "../../../scripts/stage-credential-keyring.mjs";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const AGENT_BUNDLE_SOURCE_RELATIVE = "apps/spark-cli/packages/cli/dist/spark.cjs";

/**
 * Reason for the fix (2026-10-24 real machine): the node_repl MCP server (including the inlined CUA agent runtime)
 * is not in spark.cjs - the agent launches it from the ~/.spark plugin cache. The dev spark.cjs is
 * a pure esbuild bundle (no SEA assets), and the bootstrap filesystem seed rootCandidates also
 * cannot resolve apps/spark-cli/packages/node-repl-host (cwd is the workspace, not the repo layout),
 * so the dev agent could only consume what was already in the cache; the only writer of the cache is the production agent's
 * SEA seed (embedding an old copy), and agent-side changes could never run in dev.
 * Align with the production package layout: stage the source package into glm/packages/node-repl-host, so the dev agent's
 * entrypointDir + rootCandidates[0] hits it, and on every dev start the seed refreshes the cache from this latest
 * build (the production agent overwriting it only affects sessions it starts afterward - the node_repl server process
 * is not affected by cache changes after it loads the code).
 * The packaging chain (prepare-agent-node-bundle.mjs) later re-stages the same directory with the more complete officialPluginPackages
 * logic, and staging same-source content twice here is harmless.
 */
const STAGED_NODE_REPL_HOST_ENTRIES = [
  "dist",
  ".spark-plugin",
  // LEGACY COMPAT: pre-rename plugin trees still carry this marker.
  ".zcode-plugin",
  "package.json",
  "README.md",
  "scripts",
];

export function resolveAgentBundlePaths({ repoRoot, platformKey }) {
  const glmDir = resolve(repoRoot, "packages", "desktop", "bundled-agents", platformKey, "glm");
  return {
    cliBundlePath: resolve(repoRoot, AGENT_BUNDLE_SOURCE_RELATIVE),
    glmDir,
    stagedBundlePath: resolve(glmDir, "spark.cjs"),
    stagedMetaPath: resolve(glmDir, ".node-bundle-meta.json"),
  };
}

/**
 * Rebuild the glm directory cleanly and then copy. Clearing is deliberate: electron-builder copies the whole directory
 * bundled-agents/<platform>/glm → resources/glm, and native binaries left by the last build in the local working tree
 * (zcode-agent / zcode-acp etc.) and the old meta would be packed into the installer together (a clean CI checkout would not have them, a local one does).
 */
export async function stageAgentBundle({ repoRoot, platformKey, log = console.log }) {
  const { cliBundlePath, glmDir, stagedBundlePath, stagedMetaPath } = resolveAgentBundlePaths({
    repoRoot,
    platformKey,
  });
  if (!existsSync(cliBundlePath)) {
    throw new Error(`[stage:agent-bundle] agent bundle 源产物不存在：${cliBundlePath}`);
  }
  rmSync(glmDir, { recursive: true, force: true });
  mkdirSync(glmDir, { recursive: true });
  copyFileSync(cliBundlePath, stagedBundlePath);
  const meta = {
    runtime: "electron-node",
    entry: "spark.cjs",
    platform: platformKey,
    source: AGENT_BUNDLE_SOURCE_RELATIVE,
  };
  writeFileSync(stagedMetaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  // node-repl-host staging (see the comment on STAGED_NODE_REPL_HOST_ENTRIES): a missing dist means the caller
  // has not built it yet (the defaultBuildFilters of build-desktop-agent-cli build first and then stage), skip
  // and leave it to the packaging chain to report the error, without duplicating the verification in the shared implementation.
  const nodeReplHostSource = resolve(repoRoot, "apps", "spark-cli", "packages", "node-repl-host");
  const nodeReplHostTarget = resolve(glmDir, "packages", "node-repl-host");
  if (existsSync(resolve(nodeReplHostSource, "dist", "mcp", "server.js"))) {
    mkdirSync(nodeReplHostTarget, { recursive: true });
    for (const entry of STAGED_NODE_REPL_HOST_ENTRIES) {
      const sourcePath = resolve(nodeReplHostSource, entry);
      if (existsSync(sourcePath)) {
        cpSync(sourcePath, resolve(nodeReplHostTarget, entry), { recursive: true });
      }
    }
    log(`[stage:agent-bundle] staged node-repl-host runtime for dev self-seed`);
  }
  await stageCredentialKeyring({
    sourceRoot: resolve(repoRoot, "packages/shared"),
    targetRoot: glmDir,
    platformKey,
  });
  log(`[stage:agent-bundle] staged ${stagedBundlePath}`);
  return { stagedBundlePath, stagedMetaPath };
}
