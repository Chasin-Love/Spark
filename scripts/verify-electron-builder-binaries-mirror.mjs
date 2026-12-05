#!/usr/bin/env node
// Since electron-builder 26.17, macOS packaging downloads 7zip@1.0.0 and dmg-builder@1.2.5 concurrently after signing.
// If the intranet mirror hasn't synced these new directories, the failure only surfaces as a generic 404 at the ZIP/DMG stage (CI reality on 2026-10-20).
// Before the Builder starts, this script does a read-only GET plus byte-level size/SHA-256 verification of the mirror per build-host architecture:
// warm caches or HEAD are not accepted as substitutes; anything missing fails explicitly with release/file/url. It only reads the mirror,
// never publishes and never guesses the mirror service's physical layout; sync and atomic publishing are maintained by ops.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import process from "node:process";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { resolveIntranetDepsBaseUrl } from "./intranetDefaults.mjs";

const require = createRequire(import.meta.url);
const workspaceRoot = new URL("../package.json", import.meta.url);

function resolveArgs(argv) {
  const options = {
    hostArch: process.arch,
    mirror: null,
    json: "scripts/electron-builder-binaries-macos.json",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--host-arch") {
      options.hostArch = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("--host-arch=")) {
      options.hostArch = arg.slice("--host-arch=".length);
      continue;
    }
    if (arg === "--mirror") {
      options.mirror = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg.startsWith("--mirror=")) {
      options.mirror = arg.slice("--mirror=".length);
      continue;
    }
    throw new Error(`Unsupported argument: ${arg}`);
  }
  return options;
}

function assertToolchain(manifest, rootUrl) {
  const rootRequire = createRequire(rootUrl);
  const electronBuilderEntry = rootRequire.resolve("electron-builder/package.json");
  const expected = {
    electronBuilder: require(electronBuilderEntry).version,
    appBuilderLib: require(
      require.resolve("app-builder-lib/package.json", { paths: [electronBuilderEntry] }),
    ).version,
    // dmg-builder's npm version (26.x) and its tool release tag (dmg-builder@1.2.5) are two different things;
    // this binds the npm version, while the manifest assets still name directories by release tag.
    dmgBuilder: require(
      require.resolve("dmg-builder/package.json", { paths: [electronBuilderEntry] }),
    ).version,
  };
  const mismatched = Object.entries(expected).filter(
    ([key, version]) => manifest.toolchain[key] !== version,
  );
  if (mismatched.length > 0) {
    throw new Error(
      `The mirror manifest disagrees with the installed toolchain; review and update the manifest first: ${mismatched
        .map(([key, version]) => `${key} manifest=${manifest.toolchain[key]} actual=${version}`)
        .join("; ")}`,
    );
  }
  return expected;
}

export function selectHostAssets(manifest, hostArch) {
  // Node's process.arch is "x64" on a darwin x64 host, while electron-builder-binaries
  // names its macOS tool directories x86_64; normalizing here means CI no longer needs an inline
  // node -p architecture conversion in the YAML (the colon plus space in "? : " breaks an unquoted YAML scalar).
  const normalizedArch = hostArch === "x64" ? "x86_64" : hostArch;
  const assets = manifest.hostAssets[`darwin-${normalizedArch}`];
  if (!assets || assets.length === 0) {
    throw new Error(`The manifest is missing tool assets for darwin-${normalizedArch}`);
  }
  return assets;
}

// Review CR-01: preflight requests must have a total deadline. When the mirror accepts TCP but never returns response headers,
// or returns 200 and then stops sending the body, a fetch without a signal waits without bound; this step sits outside
// bundle.mjs's bounded retries, so the macOS job could only wait for the runner timeout. AbortSignal.timeout covers connection,
// response headers and body reading end to end; the default is 60s and tests can inject a shorter deadline by parameter.
const ASSET_REQUEST_TIMEOUT_MS = 60_000;

async function downloadAsset(url, timeoutMs = ASSET_REQUEST_TIMEOUT_MS) {
  let response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`Mirror asset request failed (including timeout): ${url} ${error.message}`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${url}`);
  }
  const hash = createHash("sha256");
  let size = 0;
  const chunks = [];
  try {
    for await (const chunk of Readable.fromWeb(response.body)) {
      size += chunk.length;
      hash.update(chunk);
      chunks.push(chunk);
    }
  } catch (error) {
    throw new Error(`Mirror asset response body read failed (including stall timeout): ${url} ${error.message}`, {
      cause: error,
    });
  }
  return { size, sha256: hash.digest("hex"), bytes: Buffer.concat(chunks) };
}

export function buildAssetUrl(mirror, asset) {
  return `${mirror.replace(/\/+$/, "")}/${encodeURIComponent(asset.release)}/${asset.file}`;
}

async function verifyAsset(mirror, asset, timeoutMs) {
  const url = buildAssetUrl(mirror, asset);
  const downloaded = await downloadAsset(url, timeoutMs);
  if (downloaded.size !== asset.size) {
    throw new Error(`size mismatch: ${url} expected=${asset.size} actual=${downloaded.size}`);
  }
  if (downloaded.sha256 !== asset.sha256) {
    throw new Error(`sha256 mismatch: ${url} expected=${asset.sha256} actual=${downloaded.sha256}`);
  }
  return { url, size: downloaded.size, sha256: downloaded.sha256 };
}

export function resolveVerifyMirror(env = process.env) {
  // Same mirror source as packages/desktop/scripts/bundle.mjs's default: an explicit mirror variable wins,
  // otherwise it is derived from the intranet deps base URL; when no intranet source is configured (open-source build) it fails explicitly,
  // because the official GitHub source is unreachable from this network, making the preflight meaningless.
  const explicit =
    env.NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR ||
    env.npm_config_electron_builder_binaries_mirror ||
    env.npm_package_config_electron_builder_binaries_mirror ||
    env.ELECTRON_BUILDER_BINARIES_MIRROR;
  if (explicit?.trim()) {
    return explicit.trim();
  }
  return `${resolveIntranetDepsBaseUrl(env)}/electron-builder-binaries/`;
}

export async function verifyElectronBuilderBinariesMirror({
  manifest,
  mirror,
  hostArch,
  toolchain,
  timeoutMs,
} = {}) {
  const resolvedManifest =
    manifest ?? require(require.resolve("./electron-builder-binaries-macos.json", import.meta.url));
  const resolvedMirror = (mirror ?? resolveVerifyMirror()).trim();
  if (!resolvedMirror) {
    throw new Error("Missing Builder tool mirror address (--mirror or ELECTRON_BUILDER_BINARIES_MIRROR)");
  }
  const resolvedToolchain = toolchain ?? assertToolchain(resolvedManifest, workspaceRoot);
  const assets = selectHostAssets(resolvedManifest, hostArch);
  const verified = [];
  for (const asset of assets) {
    verified.push(await verifyAsset(resolvedMirror, asset, timeoutMs));
  }
  return { toolchain: resolvedToolchain, hostArch, mirror: resolvedMirror, verified };
}

async function main() {
  if (process.argv.includes("-h") || process.argv.includes("--help")) {
    console.log(`Read-only preflight of the electron-builder tool mirror

Usage:
  node scripts/verify-electron-builder-binaries-mirror.mjs [--host-arch <arm64|x86_64>] [--mirror <url>]

Defaults to ELECTRON_BUILDER_BINARIES_MIRROR and the current build host architecture.`);
    process.exit(0);
  }

  const options = resolveArgs(process.argv.slice(2));
  const result = await verifyElectronBuilderBinariesMirror(options);
  for (const asset of result.verified) {
    console.log(`[mirror-check] ok ${asset.url} size=${asset.size} sha256=${asset.sha256}`);
  }
}

// Fix rationale (review CR-02): hand-splicing a file:/// URL turns an absolute POSIX path into
// file:////... (four slashes), which never equals import.meta.url, so main() never runs and
// the CI preflight fake-succeeds with exit code 0. File paths must go through pathToFileURL() (same as bundle.mjs).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
