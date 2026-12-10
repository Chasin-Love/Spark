import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm, statfs } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { HostApiNetworkTransport, createServiceLogger } from "@spark/services/node";
import type {
  PreinstalledToolError,
  PreinstalledToolManifest,
} from "@spark/shared/preinstalled-tools";

export class PreinstalledToolFailure extends Error {
  constructor(
    readonly kind: PreinstalledToolError,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PreinstalledToolFailure";
  }
}

/** File writing, extraction or publishing can all exhaust disk; the outer phase must not overwrite ENOSPC. */
export function classifyPreinstalledToolFailure(
  error: unknown,
  fallback: PreinstalledToolError,
): PreinstalledToolError {
  const pending = [error];
  const seen = new Set<unknown>();
  let kind = fallback;
  while (pending.length) {
    const current = pending.pop();
    if (typeof current !== "object" || current === null || seen.has(current)) continue;
    seen.add(current);
    if ("code" in current && current.code === "ENOSPC") return "disk-space";
    if (current instanceof PreinstalledToolFailure) kind = current.kind;
    if ("cause" in current) pending.push(current.cause);
    if (current instanceof AggregateError) pending.push(...current.errors);
  }
  return kind;
}

export async function checkPreinstalledToolSpace(
  directory: string,
  manifest: PreinstalledToolManifest,
): Promise<void> {
  const space = await statfs(directory, { bigint: true });
  const needed = BigInt(manifest.archive.sizeBytes) + BigInt(manifest.installedSizeBytes);
  if (space.bavail * space.bsize < needed)
    throw new PreinstalledToolFailure("disk-space", "Not enough free space for both the archive and the unpacked files");
}

const downloadErrorDepth = { network: 1, interrupted: 2, checksum: 3 } as const;

export async function downloadPreinstalledTool(options: {
  manifest: PreinstalledToolManifest;
  archive: string;
  signal: AbortSignal;
  createNetwork(): HostApiNetworkTransport;
  progress(bytes: number): void;
  phase(value: "downloading" | "verifying"): void;
  operationId: string;
  log: ReturnType<typeof createServiceLogger>;
}): Promise<void> {
  const { manifest, archive, signal } = options;
  const network = options.createNetwork();
  let deepest: PreinstalledToolFailure | undefined;
  try {
    for (const [candidate, url] of manifest.downloadUrls.entries()) {
      signal.throwIfAborted();
      options.phase("downloading");
      options.progress(0);
      let errorKind: PreinstalledToolError = "network";
      try {
        const response = await network.fetch(url, {
          signal,
          headers: { "accept-encoding": "identity" },
        });
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw new Error(`Download response unavailable: ${response.status}`);
        }
        const hash = createHash("sha256");
        let downloaded = 0;
        errorKind = "interrupted";
        const progress = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            downloaded += chunk.length;
            if (downloaded > manifest.archive.sizeBytes) {
              // Overlong content is an integrity error, not a network interruption; the stream-read phase must also keep this classification.
              callback(new PreinstalledToolFailure("checksum", "The download is larger than the manifest says"));
              return;
            }
            hash.update(chunk);
            options.progress(downloaded);
            callback(null, chunk);
          },
        });
        await pipeline(
          Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
          progress,
          createWriteStream(archive, { flags: "wx" }),
          { signal },
        );
        errorKind = "checksum";
        options.phase("verifying");
        if (
          downloaded !== manifest.archive.sizeBytes ||
          hash.digest("hex") !== manifest.archive.sha256
        )
          throw new PreinstalledToolFailure("checksum", "Resource size or SHA-256 does not match");
        return;
      } catch (error) {
        if (signal.aborted) throw error;
        const kind = classifyPreinstalledToolFailure(error, errorKind);
        if (kind === "disk-space")
          throw new PreinstalledToolFailure(kind, "Not enough space to write the download", { cause: error });
        const failure = new PreinstalledToolFailure(
          kind,
          error instanceof Error ? error.message : String(error),
          { cause: error },
        );
        options.log.warn(undefined, "Download candidate failed", {
          operationId: options.operationId,
          resourceId: manifest.resourceId,
          candidate: candidate + 1,
          errorKind: kind,
          error: failure.message,
          causeCode: findCauseCode(error),
        });
        await rm(archive, { force: true });
        const rank = (value: PreinstalledToolError) =>
          downloadErrorDepth[value as keyof typeof downloadErrorDepth] ?? 0;
        if (!deepest || rank(kind) > rank(deepest.kind)) deepest = failure;
      }
    }
    throw deepest ?? new PreinstalledToolFailure("network", "No download candidate is available");
  } finally {
    // The adapter caches network settings; each preparation holds its own, and the connection pool releases only after the response body ends.
    if (signal.aborted) network.dispose();
    await network.disposeAndWait();
  }
}

function findCauseCode(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}
