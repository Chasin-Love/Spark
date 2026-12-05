// Download and organize the GLM platform binaries.
//
// Development prefers launching from SPARK_AGENT_WORKDIR / the sibling repository source; only packaged builds, production
// and source-less dev environments need this script to prepare platform binaries ahead of time. The directory layout serves both local packaging and remote deployment:
// - the current target platform goes to bundled-agents, for local runs / direct bundling into packages
// - remote-only platforms go to mock-cdn, for remote deploy to pull per platform

import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import https from "https";
import http from "http";
import { createRequire } from "module";
import { fileURLToPath, pathToFileURL } from "url";
import { resolveIntranetDepsBaseUrl } from "./intranetDefaults.mjs";
import { isVendorEngineEnabled } from "./vendorEngineGate.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(__dirname, "..");

function readSparkAgentRuntimeVersion() {
  const runtimeSourcePath = path.join(REPO_ROOT, "packages/shared/src/zcode-agent-runtime.ts");
  const runtimeSource = fs.readFileSync(runtimeSourcePath, "utf8");
  const match = runtimeSource.match(/version:\s*["']([^"']+)["']/);
  if (!match?.[1]) {
    throw new Error("Unable to parse ZCode Agent runtime version");
  }
  return match[1];
}

export const GLM_RUNTIME_VERSION = readSparkAgentRuntimeVersion();
// Bugfix: GLM binaries are released per zcode-cli version, and the old deps/zcode-cli would reuse the old directory after a version upgrade.
// Read glm.version from the shared runtime here, so the download directory matches the version source of the remote manifest/cache.
function resolveDefaultGlmBinaryDownloadBaseUrl(env = process.env) {
  return `${resolveIntranetDepsBaseUrl(env)}/zcode-cli-${GLM_RUNTIME_VERSION}`;
}

function normalizePlatform(raw) {
  switch (raw) {
    case "mac":
    case "macos":
    case "darwin":
    case "osx":
      return "darwin";
    case "win":
    case "windows":
    case "win32":
      return "win32";
    case "linux":
      return "linux";
    default:
      return raw;
  }
}

function normalizeArch(raw) {
  switch (raw) {
    case "x86_64":
    case "x64":
    case "amd64":
      return "x64";
    case "aarch64":
    case "arm64":
      return "arm64";
    default:
      return raw;
  }
}

function detectPlatform() {
  const s =
    process.platform === "win32" ? "win32" : execSync("uname -s").toString().trim().toLowerCase();
  return normalizePlatform(s);
}

function detectArch() {
  const m =
    process.arch === "x64"
      ? "x64"
      : process.arch === "arm64"
        ? "arm64"
        : execSync("uname -m").toString().trim();
  return normalizeArch(m);
}

export function resolveGlmDownloadName(platform, arch) {
  // Bugfix: the Windows artifact naming was restored to zcode-windows-*.exe, avoiding continued requests for the wrong filename.
  if (platform === "win32") {
    return `zcode-windows-${arch}.exe`;
  }

  return `zcode-${platform}-${arch}`;
}

export function resolveGlmDownloadBaseUrl(env = process.env) {
  return env.GLM_BINARY_DOWNLOAD_BASE_URL || resolveDefaultGlmBinaryDownloadBaseUrl(env);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null;
}

export function isGlmBundleMetaMatch(meta, expected) {
  if (!isPlainObject(meta)) {
    return false;
  }

  const provider = typeof meta.provider === "string" ? meta.provider : null;
  const version = typeof meta.version === "string" ? meta.version : null;
  const platform = typeof meta.platform === "string" ? meta.platform : null;
  const source = typeof meta.source === "string" ? meta.source : null;

  return (
    provider === "glm" &&
    version === expected.version &&
    platform === expected.platform &&
    source === expected.source
  );
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    // Bugfix: an interrupted historical download or manual edit can leave a corrupt meta.
    // When parsing fails the cache is not hit; a fresh download for the current GLM version follows and the meta is rewritten.
    return null;
  }
}

function writeGlmBundleMeta(outputDir, expectedMeta) {
  const metadata = JSON.stringify(
    {
      provider: "glm",
      version: expectedMeta.version,
      platform: expectedMeta.platform,
      source: expectedMeta.source,
    },
    null,
    2,
  );
  fs.writeFileSync(path.join(outputDir, ".bundle-meta.json"), `${metadata}\n`, "utf8");
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const file = fs.createWriteStream(dest);
    mod
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          file.close();
          fs.unlinkSync(dest);
          return download(res.headers.location, dest).then(resolve, reject);
        }
        if (res.statusCode !== 200) {
          file.close();
          fs.unlinkSync(dest);
          return reject(new Error(`Download failed: HTTP ${res.statusCode}`));
        }
        res.pipe(file);
        file.on("finish", () => file.close(resolve));
        file.on("error", reject);
      })
      .on("error", (err) => {
        file.close();
        fs.unlink(dest, () => {});
        reject(err);
      });
  });
}

export async function main() {
  const platform =
    normalizePlatform(process.argv[2] || process.env.SPARK_TARGET_OS || "") || detectPlatform();
  const arch =
    normalizeArch(process.argv[3] || process.env.SPARK_TARGET_ARCH || "") || detectArch();
  const forceRemoteOutput = process.env.SPARK_FORCE_REMOTE_MOCK_CDN === "1";

  const localPlatform = normalizePlatform(process.env.SPARK_TARGET_OS || "") || detectPlatform();
  const localArch = normalizeArch(process.env.SPARK_TARGET_ARCH || "") || detectArch();

  if (!isVendorEngineEnabled()) {
    console.log("==> glm binary download: skipped. The vendor engine download is OFF (the default).");
    console.log("    To allow it: Settings > General > Vendor engine download, or set SPARK_VENDOR_ENGINE=1.");
    process.exit(0);
  }

  const platformKey = `${platform}-${arch}`;
  const localKey = `${localPlatform}-${localArch}`;

  const repoRoot = REPO_ROOT;

  const localOutputDir = path.join(repoRoot, "packages/desktop/bundled-agents", platformKey, "glm");
  const version = require(path.join(repoRoot, "package.json")).version;
  const remoteOutputDir = path.join(
    repoRoot,
    "packages/desktop/mock-cdn/releases",
    version,
    "glm",
    platformKey,
  );
  const outputDir = forceRemoteOutput
    ? remoteOutputDir
    : platformKey === localKey
      ? localOutputDir
      : remoteOutputDir;

  const binaryName = platform === "win32" ? "spark-agent.exe" : "spark-agent";
  const binaryPath = path.join(outputDir, binaryName);

  const baseUrl = resolveGlmDownloadBaseUrl();
  const downloadUrl = `${baseUrl}/${resolveGlmDownloadName(platform, arch)}`;
  const expectedMeta = {
    version: GLM_RUNTIME_VERSION,
    platform: platformKey,
    source: downloadUrl,
  };
  const metadataPath = path.join(outputDir, ".bundle-meta.json");

  console.log("==> glm binary download");
  console.log(`    version:  v${expectedMeta.version}`);
  console.log(`    platform: ${platformKey}`);
  console.log(`    target:   ${binaryPath}`);

  if (fs.existsSync(binaryPath)) {
    const existingMeta = readJsonFile(metadataPath);
    if (isGlmBundleMetaMatch(existingMeta, expectedMeta)) {
      console.log(`    [skip] glm v${expectedMeta.version} already exists, skipping`);
      process.exit(0);
    }
  }

  fs.mkdirSync(outputDir, { recursive: true });

  if (forceRemoteOutput) {
    const bundledBinaryPath = path.join(localOutputDir, binaryName);
    const bundledMetadataPath = path.join(localOutputDir, ".bundle-meta.json");
    const bundledMeta = readJsonFile(bundledMetadataPath);
    if (fs.existsSync(bundledBinaryPath) && isGlmBundleMetaMatch(bundledMeta, expectedMeta)) {
      // Bugfix: when the local platform and the remote platform are the same, the old logic only wrote bundled-agents,
      // so remote deploy couldn't find the platform's resources in mock-cdn.
      // Only version-matching bundled artifacts are backfilled here, avoiding copying old GLM binaries into mock-cdn.
      fs.copyFileSync(bundledBinaryPath, binaryPath);
      writeGlmBundleMeta(outputDir, expectedMeta);
      if (platform !== "win32") {
        try {
          fs.chmodSync(binaryPath, 0o755);
        } catch {}
      }
      console.log(`    [copy] bundled -> mock-cdn (${bundledBinaryPath})`);
      process.exit(0);
    }
  }

  // Bugfix: in CI (e.g. GitLab Docker) the system temp directory and the repository are often on different mounts, and `rename` reports EXDEV;
  // the download temp file lives in the same directory as the target, guaranteeing an atomic same-volume replacement.
  const tmpFile = path.join(outputDir, `.glm-dl-${Date.now()}.part`);

  try {
    console.log(`    [download] ${downloadUrl}`);
    await download(downloadUrl, tmpFile);
    // Bugfix: the old logic judged the cache by file existence alone, reusing the old binary after a GLM version upgrade.
    // Now that the GLM runtime version is reliably available, the binary and meta are rewritten after each download and later runs hit the cache by version.
    fs.rmSync(binaryPath, { force: true });
    fs.renameSync(tmpFile, binaryPath);

    if (platform !== "win32") {
      try {
        fs.chmodSync(binaryPath, 0o755);
      } catch {}
    }
    writeGlmBundleMeta(outputDir, expectedMeta);

    console.log(`==> Done! glm (${platformKey}) -> ${binaryPath}`);
  } catch (err) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
    console.error(`    [error] ${err.message}`);
    process.exit(1);
  }
}

const entryHref = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (entryHref === import.meta.url) {
  await main();
}
