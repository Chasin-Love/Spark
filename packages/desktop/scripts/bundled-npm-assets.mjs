// Bundled npm: the desktop agent runs on Electron's Node; when the user's machine has no Node installed, the npm/npx of stdio MCP
// falls back to the npm staged here (spec: apps/spark-cli/docs/design/v2/mcp-node-fallback.md).
//
// Why download the registry tarball instead of adding a pnpm dependency: the repo uses node-linker=hoisted, and the npm package's
// npm/npx bins would be linked into the root node_modules/.bin, overriding the developer's own npm (the new npm does not yet support the repo's
// pinned Node minor version). Here it is downloaded by fixed version + registry sha512 and cached, so the development toolchain is unaffected.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { downloadPrebuiltArchive } from "../../../scripts/prebuilt-binary-download.mjs";
import { extractPrebuiltArchive } from "../../../scripts/prebuilt-binary-extract.mjs";

// engines.node must accept the Node bundled with Electron (Electron 44 = Node 24.21); update the digest in sync when upgrading.
export const BUNDLED_NPM_VERSION = "12.2.0";
export const BUNDLED_NPM_INTEGRITY =
  "sha512-ZsJjKpTnlmSXOLLXiU1xDCzC4Wlok4IwZmh/aw2KUuXytU7q6qMv/cUT7MoeSf95Slwuw/lRXYefGzGCspHPNQ==";
/** Location relative to the glm directory (the directory where spark.cjs lives); the same convention as bootstrap mcp-node-fallback.ts. */
export const BUNDLED_NPM_STAGED_SEGMENTS = ["node-runtime", "npm"];
const NPM_REGISTRY_TARBALL_BASE = "https://registry.npmjs.org/npm/-/";
const NPM_TARBALL_PACKAGE_DIR = "package";
const NPM_REQUIRED_ENTRIES = ["bin/npm-cli.js", "bin/npx-cli.js"];
const NPM_RUN_SCRIPT_SPAWN_ARGS = [
  "node_modules",
  "@npmcli",
  "run-script",
  "lib",
  "make-spawn-args.js",
];
const NPM_RUN_SCRIPT_SPAWN_OPTIONS = `  const spawnOpts = {
    env: spawnEnv,
    stdioString,
    stdio,
    cwd: path,
    shell: scriptShell,
  }`;
const NPM_RUN_SCRIPT_HIDDEN_SPAWN_OPTIONS = `  const spawnOpts = {
    env: spawnEnv,
    stdioString,
    stdio,
    cwd: path,
    shell: scriptShell,
    // Spark change: the outer hide flag is not recursive; Electron Node's npm sub-shell needs its blank window hidden separately.
    windowsHide: process.platform === 'win32' && process.versions.electron !== undefined,
  }`;
// npm help is not supported; removing the docs and man pages saves about 3MB.
const EXCLUDED_TOP_LEVEL_ENTRIES = new Set(["docs", "man"]);
const SHA512_PREFIX = "sha512-";

export function bundledNpmTarballUrl(version) {
  return `${NPM_REGISTRY_TARBALL_BASE}npm-${version}.tgz`;
}

/**
 * Verify and cache the tarball, then unpack it and copy it into `<glmDir>/node-runtime/npm`. Returns the npm root directory after staging.
 * download / extract can be injected, so tests need no network.
 */
export async function stageBundledNpm({
  cacheDir,
  download = downloadPrebuiltArchive,
  extract = extractPrebuiltArchive,
  glmDir,
  integrity = BUNDLED_NPM_INTEGRITY,
  version = BUNDLED_NPM_VERSION,
}) {
  const tarballPath = await ensureVerifiedTarball({ cacheDir, download, integrity, version });
  const workDir = await mkdtemp(join(tmpdir(), "zcode-bundled-npm-"));
  try {
    extract({ archiveExt: "tgz", archivePath: tarballPath, cwd: workDir, extractDir: workDir });
    const packageRoot = join(workDir, NPM_TARBALL_PACKAGE_DIR);
    await assertNpmEntries(packageRoot);
    await patchNpmRunScriptWindowsHide(packageRoot);
    const targetRoot = join(glmDir, ...BUNDLED_NPM_STAGED_SEGMENTS);
    await rm(targetRoot, { force: true, recursive: true });
    await cp(packageRoot, targetRoot, {
      filter: (source) => !isExcludedTopLevelEntry(packageRoot, source),
      recursive: true,
    });
    return targetRoot;
  } finally {
    await rm(workDir, { force: true, recursive: true });
  }
}

async function ensureVerifiedTarball({ cacheDir, download, integrity, version }) {
  const tarballPath = join(cacheDir, `npm-${version}.tgz`);
  if (await isTarballValid(tarballPath, integrity)) return tarballPath;

  await mkdir(cacheDir, { recursive: true });
  const temporaryPath = `${tarballPath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await download(bundledNpmTarballUrl(version), temporaryPath);
    if (!(await isTarballValid(temporaryPath, integrity))) {
      throw new Error(`[bundled-npm] sha512 mismatch for npm@${version}`);
    }
    await rename(temporaryPath, tarballPath);
    return tarballPath;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function isTarballValid(tarballPath, integrity) {
  try {
    return (await sha512Integrity(tarballPath)) === integrity;
  } catch {
    return false;
  }
}

function sha512Integrity(path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash("sha512");
    createReadStream(path)
      .on("error", rejectPromise)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolvePromise(`${SHA512_PREFIX}${hash.digest("base64")}`));
  });
}

async function assertNpmEntries(packageRoot) {
  for (const entry of NPM_REQUIRED_ENTRIES) {
    const entryPath = join(packageRoot, ...entry.split("/"));
    try {
      await access(entryPath);
    } catch (error) {
      throw new Error(`[bundled-npm] missing npm entry ${entry} in ${packageRoot}`, {
        cause: error,
      });
    }
  }
}

async function patchNpmRunScriptWindowsHide(packageRoot) {
  const sourcePath = join(packageRoot, ...NPM_RUN_SCRIPT_SPAWN_ARGS);
  const source = await readFile(sourcePath, "utf8");
  if (source.split(NPM_RUN_SCRIPT_SPAWN_OPTIONS).length !== 2) {
    throw new Error(
      "[bundled-npm] expected one run-script spawn-options block; review the npm patch",
    );
  }
  await writeFile(
    sourcePath,
    source.replace(NPM_RUN_SCRIPT_SPAWN_OPTIONS, NPM_RUN_SCRIPT_HIDDEN_SPAWN_OPTIONS),
  );
}

function isExcludedTopLevelEntry(packageRoot, source) {
  const relativePath = relative(packageRoot, source);
  return !relativePath.includes(sep) && EXCLUDED_TOP_LEVEL_ENTRIES.has(basename(source));
}
