import { normalizeRemoteConnectionError } from "@spark/shared";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join } from "node:path";
import {
  SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME,
  SPARK_VERSION,
  normalizeRemoteAssetInstallMode,
  sourceServerReleaseDescriptorSchema,
  type RemoteTarget,
  type SourceServerReleaseArchive,
  type SourceServerReleaseDescriptor,
} from "@spark/shared";
import {
  buildReleaseAssetUrlCandidates,
  buildReleaseBaseCandidates,
} from "@spark/server/remote/remoteAssetCdn.js";
import {
  resolveRemoteAssetFetch,
  type RemoteAssetNetworkPort,
} from "@spark/server/remote/remoteAssetNetwork.js";
import { createUnsupportedRemotePlatformError } from "@spark/server/remote/remotePlatformSupport.js";
import type {
  ServerReleaseAsset,
  SourceServerProbeResult,
  TransportContext,
} from "@spark/server/source-server";
import type { WindowRemoteAssetDirs } from "./windowRemoteConnectionRegistry.js";
import {
  assertDescriptorMatchesPin,
  keepSecureArchiveUrls,
} from "./sourceServerDescriptorPin.js";

/** Caller context of release resolution: local requests respond to cancellation, and the local download writes progress at the `download` phase (R3 section 6.3). */
export interface SourceServerReleaseResolveOptions extends Pick<
  TransportContext,
  "signal" | "onLog"
> {
  metadataOnly?: boolean;
}

interface ResolvedDescriptor {
  descriptor: SourceServerReleaseDescriptor;
  releaseBases: string[];
}

async function pathExists(path: string): Promise<boolean> {
  return await access(path).then(
    () => true,
    () => false,
  );
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyArchive(path: string, archive: SourceServerReleaseArchive): Promise<boolean> {
  const fileStat = await stat(path).catch(() => null);
  if (!fileStat?.isFile() || fileStat.size !== archive.sizeBytes) return false;
  return (await sha256File(path)) === archive.sha256;
}

function readDescriptor(text: string): SourceServerReleaseDescriptor {
  const descriptor = sourceServerReleaseDescriptorSchema.parse(JSON.parse(text));
  if (descriptor.version !== SPARK_VERSION) {
    throw new Error(
      `Source Server descriptor version mismatch: expected ${SPARK_VERSION}, received ${descriptor.version}`,
    );
  }
  return descriptor;
}

function findArchive(
  descriptor: SourceServerReleaseDescriptor,
  target: string,
): SourceServerReleaseArchive {
  const archive = descriptor.archives.find((candidate) => candidate.target === target);
  if (!archive) throw new Error(`Source Server descriptor is missing target: ${target}`);
  return archive;
}

function resolveArchiveUrls(releaseBases: string[], archive: SourceServerReleaseArchive): string[] {
  const absolute = archive.urls.filter((url) => /^https?:\/\//u.test(url));
  const relative = archive.urls.filter((url) => !/^https?:\/\//u.test(url));
  // 45b: https only (plain http only for this computer).
  const secure = keepSecureArchiveUrls(
    Array.from(new Set([...absolute, ...buildReleaseAssetUrlCandidates(releaseBases, relative)])),
  );
  if (secure.length === 0) {
    throw new Error(`Source Server archive has no https download address: ${archive.fileName}`);
  }
  return secure;
}

async function writeTextAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

async function resolveLocalDescriptor(
  releaseDir: string,
  target: string,
): Promise<{ archive: SourceServerReleaseArchive; archivePath: string } | null> {
  const descriptorPath = join(releaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME);
  if (!(await pathExists(descriptorPath))) return null;
  const descriptor = readDescriptor(await readFile(descriptorPath, "utf8"));
  const archive = findArchive(descriptor, target);
  const archivePath = join(releaseDir, archive.fileName);
  if (!(await verifyArchive(archivePath, archive))) {
    throw new Error(`Source Server local archive failed descriptor verification: ${archivePath}`);
  }
  return { archive, archivePath };
}

async function resolveRemoteDescriptor(
  remoteAssets: WindowRemoteAssetDirs,
  cacheRoot: string | null,
  remoteAssetNetwork?: RemoteAssetNetworkPort,
  signal?: AbortSignal,
): Promise<ResolvedDescriptor> {
  const releaseBases = buildReleaseBaseCandidates(
    remoteAssets.remoteCdnBaseUrls ??
      (remoteAssets.remoteCdnBaseUrl ? [remoteAssets.remoteCdnBaseUrl] : []),
    SPARK_VERSION,
  );
  const descriptorUrls = buildReleaseAssetUrlCandidates(releaseBases, [
    SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME,
  ]);
  const cachedDescriptorPath = cacheRoot
    ? join(cacheRoot, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME)
    : null;
  let lastError: unknown;
  const fetchImpl = resolveRemoteAssetFetch(remoteAssetNetwork);
  for (const url of descriptorUrls) {
    try {
      const response = await fetchImpl(url, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      assertDescriptorMatchesPin(text);
      const descriptor = readDescriptor(text);
      if (cachedDescriptorPath) await writeTextAtomic(cachedDescriptorPath, text);
      return { descriptor, releaseBases };
    } catch (error) {
      // Cancellation is not a candidate-address failure: do not try the next address, and do not fall back to the cached descriptor.
      signal?.throwIfAborted();
      lastError = error;
    }
  }
  if (cachedDescriptorPath && (await pathExists(cachedDescriptorPath))) {
    const cachedText = await readFile(cachedDescriptorPath, "utf8");
    assertDescriptorMatchesPin(cachedText);
    return {
      descriptor: readDescriptor(cachedText),
      releaseBases,
    };
  }
  throw new Error("Unable to resolve Source Server release descriptor", { cause: lastError });
}

/** Local download progress: same message format as upload progress, written at most once every 500ms, topped up to 100% when the download ends. */
function createDownloadProgress(totalBytes: number, onLog: TransportContext["onLog"]) {
  const startedAt = Date.now();
  let receivedBytes = 0;
  // Even the first progress waits a full 500ms: a speed computed from only the first data chunk runs high and distorts the estimated time remaining.
  let reportedAt = startedAt;
  const report = () => {
    reportedAt = Date.now();
    const progress = totalBytes > 0 ? Math.min(1, receivedBytes / totalBytes) : 0;
    const seconds = Math.max(0.001, (reportedAt - startedAt) / 1000);
    onLog?.({
      phase: "download",
      message: `download progress: ${(progress * 100).toFixed(1)}% (${(receivedBytes / 1048576).toFixed(1)}/${(totalBytes / 1048576).toFixed(1)} MB, ${(receivedBytes / 1048576 / seconds).toFixed(2)} MB/s)`,
      progress,
    });
  };
  return {
    add(bytes: number) {
      receivedBytes += bytes;
      if (Date.now() - reportedAt >= 500) report();
    },
    finish: report,
  };
}

async function downloadArchive(
  archive: SourceServerReleaseArchive,
  urls: string[],
  cacheRoot: string,
  remoteAssetNetwork?: RemoteAssetNetworkPort,
  { signal, onLog }: Pick<TransportContext, "signal" | "onLog"> = {},
): Promise<string> {
  await mkdir(cacheRoot, { recursive: true });
  const cached = join(cacheRoot, archive.fileName);
  if (await verifyArchive(cached, archive)) return cached;
  await rm(cached, { force: true });
  // Why (ZCT-2117527614209818624): downloading the ~90MB archive here used to write no log and accept no cancellation.
  // On a slow network the update sat at "Checking the remote device" for minutes, and the wizard could not cancel, only wait for the download to finish or the network to time out.
  onLog?.({ phase: "download", message: `Downloading Source Server ${archive.version}` });
  let lastError: unknown;
  const fetchImpl = resolveRemoteAssetFetch(remoteAssetNetwork);
  for (const url of urls) {
    const temporary = `${cached}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const response = await fetchImpl(url, { signal });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const progress = createDownloadProgress(archive.sizeBytes, onLog);
      await pipeline(
        Readable.fromWeb(response.body as never),
        async function* (source: AsyncIterable<Buffer>) {
          for await (const chunk of source) {
            progress.add(chunk.length);
            yield chunk;
          }
        },
        createWriteStream(temporary, { mode: 0o600 }),
        { signal },
      );
      progress.finish();
      if (!(await verifyArchive(temporary, archive))) {
        throw new Error(`Source Server archive checksum mismatch: ${archive.fileName}`);
      }
      await rename(temporary, cached);
      return cached;
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      // Cancellation is not a candidate-address failure: delete the temp file and end directly, without trying the next address.
      signal?.throwIfAborted();
      lastError = error;
    }
  }
  throw new Error(`Unable to download Source Server release ${archive.fileName}`, {
    cause: lastError,
  });
}

export async function resolveSourceServerReleaseAsset(
  ...args: Parameters<typeof resolveReleaseAsset>
): Promise<ServerReleaseAsset> {
  try {
    return await resolveReleaseAsset(...args);
  } catch (error) {
    // Why: after the first install passed the window's connection signal to the resolver, "cancel connection" aborted the download with a reason-less abort(),
    // throwing a read-only DOMException; writing a code onto it throws TypeError, so the cancel was recorded as a download failure (unknown, error level).
    // A cancel is not a download failure; rethrow the cancel reason as-is and let the caller wrap up as cancellation.
    args[4]?.signal?.throwIfAborted();
    const failure = normalizeRemoteConnectionError(error, "download");
    throw Object.assign(error instanceof Error ? error : new Error(failure.message), failure);
  }
}

async function resolveReleaseAsset(
  probe: SourceServerProbeResult,
  remoteAssets: WindowRemoteAssetDirs,
  remoteTarget: Exclude<RemoteTarget, { kind: "server" }>,
  remoteAssetNetwork?: RemoteAssetNetworkPort,
  options: SourceServerReleaseResolveOptions = {},
): Promise<ServerReleaseAsset> {
  if (
    (probe.platform !== "linux" && probe.platform !== "darwin") ||
    (probe.arch !== "x64" && probe.arch !== "arm64")
  ) {
    // Why: the English rejection message had no public code and was fallen back by the download phase to remote-download-failed,
    // so devices like riscv64 saw "download failed" and were advised to retry; an unsupported platform should use a dedicated code and a Chinese reason.
    // Why: the reason used to be written as "Linux / macOS", and connection-error redaction treated the bare `/` after the space as a path and masked to end of line,
    // so the user only saw "only Linux [redacted-path] provided". Redaction cannot tell a path from a separator, so enumeration now uses the Chinese enumeration comma.
    throw createUnsupportedRemotePlatformError(
      `${probe.platform}-${probe.arch} devices are not supported: the remote service is only available for Linux and macOS on x64 and arm64`,
    );
  }
  const target = `${probe.platform}-${probe.arch}`;
  const installMode =
    remoteTarget.kind === "ssh"
      ? normalizeRemoteAssetInstallMode(remoteTarget.assetInstallMode)
      : "local-download-upload";
  const cacheRoot = remoteAssets.remoteCacheDir
    ? join(remoteAssets.remoteCacheDir, "source-server", SPARK_VERSION)
    : null;

  if (
    remoteTarget.kind === "ssh" &&
    remoteAssets.sourceServerArtifactPolicy === "development-content-addressed"
  ) {
    if (!remoteAssets.mockCdnDir) {
      throw new Error(
        "Development Source Server release is unavailable; run pnpm bootstrap:with-remote",
      );
    }
    const releaseDir = join(remoteAssets.mockCdnDir, "releases", SPARK_VERSION);
    const local = await resolveLocalDescriptor(releaseDir, target);
    if (!local) {
      // Why: the dev-mode CDN fallback would disguise a bootstrap failure as a successful connection and keep running same-version old code.
      // The content-addressed dev strategy may only consume this round's local descriptor/archive; when missing, it must fail explicitly.
      throw new Error(
        "Development Source Server release descriptor is unavailable; run pnpm bootstrap:with-remote",
      );
    }
    return {
      localArchivePath: local.archivePath,
      target,
      version: SPARK_VERSION,
      sha256: local.archive.sha256,
      sizeBytes: local.archive.sizeBytes,
      urls: local.archive.urls,
    };
  }

  if (installMode === "local-download-upload") {
    // Why: dev mode used to trust the gitignored dist-release directly; after same-version source changes it would still deploy the old package.
    // Now only local artifacts staged into mock-cdn this round and passing descriptor SHA/size validation are accepted.
    const localReleaseDirs = remoteAssets.mockCdnDir
      ? [join(remoteAssets.mockCdnDir, "releases", SPARK_VERSION)]
      : [];
    for (const releaseDir of localReleaseDirs) {
      const local = await resolveLocalDescriptor(releaseDir, target);
      if (!local) continue;
      return {
        localArchivePath: local.archivePath,
        target,
        version: SPARK_VERSION,
        sha256: local.archive.sha256,
        sizeBytes: local.archive.sizeBytes,
        urls: local.archive.urls,
      };
    }
  }

  const resolvedDescriptor = await resolveRemoteDescriptor(
    remoteAssets,
    cacheRoot,
    remoteAssetNetwork,
    options.signal,
  );
  const archive = findArchive(resolvedDescriptor.descriptor, target);
  const urls = resolveArchiveUrls(resolvedDescriptor.releaseBases, archive);
  if (installMode === "remote-download" || options.metadataOnly) {
    return {
      target,
      version: SPARK_VERSION,
      sha256: archive.sha256,
      sizeBytes: archive.sizeBytes,
      urls,
    };
  }
  if (!cacheRoot)
    throw new Error(`Source Server release cache is unavailable: ${archive.fileName}`);
  return {
    localArchivePath: await downloadArchive(archive, urls, cacheRoot, remoteAssetNetwork, options),
    target,
    version: SPARK_VERSION,
    sha256: archive.sha256,
    sizeBytes: archive.sizeBytes,
    urls,
  };
}
