import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME,
  SOURCE_SERVER_RELEASE_TARGETS,
  sourceServerReleaseDescriptorSchema,
} from "@spark/shared";

/**
 * The scope of the remote assets readiness decision.
 * - `all`: default (server queue, local); the descriptor must register all four platforms and the corresponding archives must exist, and when missing the all-platform entry is called.
 * - `linux`: CI and local Docker runners declaring "only Linux targets needed this time"; the descriptor must register the two Linux targets
 *   and the corresponding archives must exist, and when missing `SPARK_ENV=test pnpm prepare:remote-assets:linux` is called, never the all-platform entry.
 */
export type SshRemoteReleaseScope = "all" | "linux";

/** The environment variable a local Docker runner uses to declare the scope to wdio. */
export const SSH_REMOTE_RELEASE_SCOPE_ENV = "SPARK_E2E_REMOTE_RELEASE_SCOPE";

export interface SshRemoteReleasePrepareRequest {
  /** The script name in the root package.json. */
  script: "prepare:remote-assets" | "prepare:remote-assets:linux";
  /** Variables layered onto the child process environment. */
  env: Record<string, string>;
  /** Arguments appended to the script; contains `--skip-agent-build` only when the agent was really built this round. */
  args: string[];
}

export interface EnsureSshRemoteReleaseAssetsOptions {
  /**
   * The release directory the SSH remote runtime uses (packages/desktop/mock-cdn/releases/<version>).
   */
  releaseDir: string;
  /** The readiness decision scope, default `all`. */
  scope?: SshRemoteReleaseScope;
  /** The CI installer must come from the current commit; not passed for local runners managed by source fingerprint. */
  buildRevision?: string;
  /**
   * Whether this round's onPrepare really built the agent bundle. Only when true does the packager skip the first target's agent build;
   * merely checking the entry exists (SPARK_E2E_SKIP_AGENT_BUILD=1) does not count, since the bundle in the workspace may come from an old build then.
   */
  agentBundleBuiltThisRun?: boolean;
  /**
   * The callback that runs the root package.json prepare script (-> @spark/server-cli stage:remote-assets),
   * injected by wdio.conf.ts to reuse runPnpmWorkspaceCommand (handling CI HOME / NODE_OPTION /
   * Windows shell). The script name and environment are decided by this helper per scope.
   */
  prepareReleaseAssets: (request: SshRemoteReleasePrepareRequest) => void | Promise<void>;
  /** File existence check, default fs/promises access; tests inject a fake implementation. */
  exists?: (path: string) => boolean | Promise<boolean>;
  /** Read descriptor text, default fs/promises readFile; tests inject a fake implementation. */
  readText?: (path: string) => Promise<string>;
  /** Build receipt writing, recording the commit only after all artifacts are ready. */
  writeText?: (path: string, text: string) => Promise<void>;
  /** Log output, default console.log; tests inject a spy. */
  onInfo?: (message: string) => void;
}

const LINUX_RELEASE_TARGETS = SOURCE_SERVER_RELEASE_TARGETS.filter((target) =>
  target.startsWith("linux-"),
);

const PREPARE_REQUESTS: Record<
  SshRemoteReleaseScope,
  Omit<SshRemoteReleasePrepareRequest, "args">
> = {
  all: { script: "prepare:remote-assets", env: {} },
  // The E2E desktop pins SPARK_ENV=test; the remote server compiles SPARK_ENV at build time, so the two ends must match.
  linux: { script: "prepare:remote-assets:linux", env: { SPARK_ENV: "test" } },
};

export function resolveSshRemoteReleaseScope(env: NodeJS.ProcessEnv): SshRemoteReleaseScope {
  const value = env[SSH_REMOTE_RELEASE_SCOPE_ENV]?.trim();
  if (!value) return "all";
  if (value === "linux") return "linux";
  throw new Error(`[e2e] ${SSH_REMOTE_RELEASE_SCOPE_ENV} 只允许 linux 或留空，收到 ${value}`);
}

async function defaultExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

const RELEASE_TARGETS_BY_SCOPE: Record<SshRemoteReleaseScope, readonly string[]> = {
  all: SOURCE_SERVER_RELEASE_TARGETS,
  linux: LINUX_RELEASE_TARGETS,
};

// Bug root cause: release artifacts have switched to the descriptor + archive layout (stage:remote-assets ->
// remoteAssetRelease.ts collectSourceServerRemoteReleaseArchives), and the old manifest-<platform>.json
// is no longer produced; continuing to use it as the sentinel would judge the new layout "incomplete" forever. Here the target and
// descriptor filename constants from @spark/shared are reused directly, avoiding drifting again.
// Bug root cause (!3777 review CR-02): the all-platform decision used to look only at file existence. A Linux-scope rebuild replaces only the two Linux
// targets and the descriptor registers only them, with the old darwin archive left in the directory; switching back to all would treat it as complete and reuse it,
// and the remote darwin install, finding no target in the descriptor, fails at the connect stage. Both scopes judge by the descriptor uniformly:
// every target in scope must be registered in the descriptor and its archive must exist.
async function listMissingReleaseAssets(
  releaseDir: string,
  targets: readonly string[],
  exists: (path: string) => boolean | Promise<boolean>,
  readText: (path: string) => Promise<string>,
): Promise<string[]> {
  const descriptorPath = join(releaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME);
  let listed: Set<string>;
  try {
    const parsed = sourceServerReleaseDescriptorSchema.parse(
      JSON.parse(await readText(descriptorPath)),
    );
    listed = new Set(parsed.archives.map((archive) => archive.target));
  } catch {
    return [SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME];
  }
  const missing: string[] = [];
  for (const target of targets) {
    const fileName = `forge-server-${target}.tar.gz`;
    if (!listed.has(target)) missing.push(`${target}（descriptor 未列出）`);
    else if (!(await exists(join(releaseDir, fileName)))) missing.push(fileName);
  }
  return missing;
}

/**
 * Bug root cause: in CI only the build:remote:assets job produces mock-cdn/releases/<version>, and it runs on
 * generic macos runner work slots; conversation e2e runs on dedicated e2e runners, whose mock-cdn workspace
 * persistence directories do not interconnect, and the directory is named by version - so after every version bump the dedicated runner necessarily lacks the new version
 * release, and onPrepare fatals directly (the missing directory of 3.12.0 in MR 2606 on 2026-09-11 was exactly this problem).
 *
 * Changed to: when the SSH environment is ready but the artifacts are incomplete, run prepare automatically first; CI must also check the current commit receipt,
 * since the same version from different sources cannot be reused. Only when it is still incomplete after prepare does it fail closed and throw.
 *
 * The idempotence criterion uses the descriptor + target archives instead of directory existence:
 * beginSourceServerRemoteReleaseGeneration deletes the descriptor at the start of a generation and writes it back atomically
 * only after all archives are collected, so the descriptor's existence means this generation is complete; a half-finished directory left by a cancelled/timed-out
 * prepare persists across jobs (the directory is named by version), and the old "skip if directory exists" criterion would make later runs of the same version
 * skip self-healing forever, with e2e failing on symptoms far from the root cause like a missing remote server bundle, needing manual directory deletion to recover.
 *
 * @returns Whether an automatic prepare was executed (false means the release was already complete and reused directly).
 */
export async function ensureSshRemoteReleaseAssets(
  options: EnsureSshRemoteReleaseAssetsOptions,
): Promise<boolean> {
  const { prepareReleaseAssets, releaseDir } = options;
  const scope = options.scope ?? "all";
  const exists = options.exists ?? defaultExists;
  const readText = options.readText ?? ((path: string) => readFile(path, "utf8"));
  const writeText =
    options.writeText ?? ((path: string, text: string) => writeFile(path, text, "utf8"));
  const buildRevision = options.buildRevision?.trim();
  const receiptPath = join(releaseDir, ".e2e-build-revision");
  const onInfo = options.onInfo ?? ((message: string) => console.log(message));
  const listMissing = () =>
    listMissingReleaseAssets(releaseDir, RELEASE_TARGETS_BY_SCOPE[scope], exists, readText);
  // Bug root cause (!3777 review CR-01 round two): the packager used to always skip the agent build in E2E. Runs that skipped the agent build
  // (Windows shard children, etc.) only checked the entry exists, so an old bundle got packed into the archive and stamped with the current commit receipt,
  // and later runs of the same commit kept reusing the wrong version's package. Reuse only when the agent was really built this round; otherwise the first target rebuilds as usual.
  const request: SshRemoteReleasePrepareRequest = {
    ...PREPARE_REQUESTS[scope],
    args: options.agentBundleBuiltThisRun === true ? ["--skip-agent-build"] : [],
  };

  const missing = await listMissing();
  // CI keeps same-version installers across jobs; looking only at file completeness would keep uploading the old package missing the execute bit from before the fix.
  const revisionMatches =
    !buildRevision || (await readText(receiptPath).catch(() => "")).trim() === buildRevision;
  if (missing.length === 0 && revisionMatches) {
    return false;
  }

  onInfo(
    `[e2e] SSH remote assets missing, incomplete or stale (scope=${scope}): ${releaseDir} ` +
      `(missing: ${missing.join(", ")}; expected revision: ${buildRevision ?? "local"}); auto-running pnpm ${request.script}`,
  );
  // Stale the old receipt first, avoiding a mid-prepare failure leaving a complete old file set that the next run mistakes for this build.
  if (buildRevision && (await exists(receiptPath))) await writeText(receiptPath, "");
  await prepareReleaseAssets(request);

  const stillMissing = await listMissing();
  if (stillMissing.length > 0) {
    throw new Error(
      `[e2e] ${request.script} completed but release still incomplete: ${releaseDir} ` +
        `(missing: ${stillMissing.join(", ")})`,
    );
  }

  if (buildRevision) await writeText(receiptPath, buildRevision);

  return true;
}
