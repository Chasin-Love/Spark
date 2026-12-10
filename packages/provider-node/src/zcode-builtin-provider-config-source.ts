import { watch, type FSWatcher } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { ProviderConfigLayerSnapshot, ProviderSource } from "@spark/provider";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import {
  decodeSparkBuiltinRelease,
  encodeSparkBuiltinRelease,
  serializeSparkBuiltinRelease,
  type SparkBuiltinRelease,
} from "./zcode-builtin-release.js";

export interface NodeSparkBuiltinProviderConfigSourceOptions {
  readonly bundledFilePath: string;
  readonly activeFilePath?: string;
  readonly watch?: boolean;
}

export type ApplySparkBuiltinReleaseResult = "updated" | "unchanged" | "stale";

/** Bundled, Active/LKG and Remote share one Release, finally published as the current Config Snapshot. */
export class NodeSparkBuiltinProviderConfigSource implements ProviderSource<ProviderConfigLayerSnapshot> {
  readonly #bundledFilePath: string;
  readonly #activeFilePath: string;
  readonly #sourceKey: string;
  readonly #watchEnabled: boolean;
  readonly #listeners = new Set<(reason: string) => void>();
  #watcher: FSWatcher | null = null;
  #observedSignature: string | null = null;
  #watchRefresh = Promise.resolve();
  #disposed = false;

  constructor(options: NodeSparkBuiltinProviderConfigSourceOptions) {
    const bundledFilePath = options.bundledFilePath.trim();
    if (!bundledFilePath) throw new Error("Built-in bundledFilePath cannot be empty");
    this.#bundledFilePath = bundledFilePath;
    this.#activeFilePath = options.activeFilePath?.trim() || bundledFilePath;
    // The old identifier held only a publish sequence; different Endpoints with the same sequence made the Registry wrongly reuse the previous source.
    // The Active path already carries the normalized Endpoint isolation scope; a Worker receives the same path, with no extra account facts appended.
    this.#sourceKey = createHash("sha256").update(resolve(this.#activeFilePath)).digest("hex");
    this.#watchEnabled = options.watch !== false;
  }

  get activeFilePath(): string {
    return this.#activeFilePath;
  }

  async read(): Promise<ProviderConfigLayerSnapshot> {
    this.#assertNotDisposed();
    let release: SparkBuiltinRelease;
    try {
      await this.#ensureWatcher();
      release = await withFileLock(this.#activeFilePath, () => this.#readAndMaterializeLocked());
    } catch {
      // Active is only a disposable cache; a directory lock, watch or atomic-materialization failure must not block
      // the Bundled baseline. When the cache boundary is unavailable, bypass Active; an invalid Bundled itself still throws here.
      release = selectReleaseCandidate(
        await readBundledReleaseCandidate(this.#bundledFilePath),
        null,
      );
    }
    this.#observedSignature ??= signatureOf(release);
    return snapshotFromRelease(release, this.#sourceKey);
  }

  async applyRemoteRelease(release: SparkBuiltinRelease): Promise<ApplySparkBuiltinReleaseResult> {
    this.#assertNotDisposed();
    await this.#ensureWatcher();
    const result = await withFileLock(this.#activeFilePath, async () => {
      this.#assertNotDisposed();
      const current = await this.#readAndMaterializeLocked();
      this.#assertNotDisposed();
      if (release.revision < current.revision) return "stale" as const;
      if (release.revision === current.revision) {
        if (serializeSparkBuiltinRelease(release) === serializeSparkBuiltinRelease(current)) {
          return "unchanged" as const;
        }
        throw new Error(`The same Built-in revision ${release.revision} has different content`);
      }
      await this.#writeActiveLocked(release);
      this.#observedSignature = signatureOf(release);
      return "updated" as const;
    });
    if (result === "updated" && !this.#disposed) this.#emit("remote-updated");
    return result;
  }

  onDidChange(listener: (reason: string) => void): () => void {
    this.#assertNotDisposed();
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#watcher?.close();
    this.#watcher = null;
    this.#listeners.clear();
  }

  async #readAndMaterializeLocked(): Promise<SparkBuiltinRelease> {
    const [bundled, active] = await Promise.all([
      readBundledReleaseCandidate(this.#bundledFilePath),
      this.#activeFilePath === this.#bundledFilePath
        ? Promise.resolve(null)
        : readReleaseCandidate(this.#activeFilePath),
    ]);
    const selected = selectReleaseCandidate(bundled, active);
    if (this.#activeFilePath !== this.#bundledFilePath) {
      const activeSignature = active?.release ? signatureOf(active.release) : null;
      if (activeSignature !== signatureOf(selected)) await this.#writeActiveLocked(selected);
    }
    return selected;
  }

  async #writeActiveLocked(release: SparkBuiltinRelease): Promise<void> {
    this.#assertNotDisposed();
    await atomicWritePrivateTextFile(
      this.#activeFilePath,
      JSON.stringify(encodeSparkBuiltinRelease(release), null, 2),
    );
  }

  async #ensureWatcher(): Promise<void> {
    await mkdir(dirname(this.#activeFilePath), { recursive: true });
    if (!this.#watchEnabled || this.#watcher || this.#disposed) return;
    const target = basename(this.#activeFilePath);
    this.#watcher = watch(dirname(this.#activeFilePath), (_eventType, fileName) => {
      if (fileName === null || fileName.toString() === target) this.#scheduleWatchRefresh();
    });
    this.#watcher.on("error", () => this.#emit("watch-error"));
  }

  #scheduleWatchRefresh(): void {
    this.#watchRefresh = this.#watchRefresh.then(async () => {
      if (this.#disposed) return;
      try {
        const release = await withFileLock(this.#activeFilePath, () =>
          this.#readAndMaterializeLocked(),
        );
        const signature = signatureOf(release);
        if (this.#disposed || signature === this.#observedSignature) return;
        this.#observedSignature = signature;
        this.#emit("file-changed");
      } catch {
        this.#emit("watch-error");
      }
    });
  }

  #emit(reason: string): void {
    if (this.#disposed) return;
    for (const listener of this.#listeners) listener(reason);
  }

  #assertNotDisposed(): void {
    if (this.#disposed) throw new Error("NodeSparkBuiltinProviderConfigSource is already disposed");
  }
}

export function createNodeSparkBuiltinProviderConfigSource(
  options: NodeSparkBuiltinProviderConfigSourceOptions,
): NodeSparkBuiltinProviderConfigSource {
  return new NodeSparkBuiltinProviderConfigSource(options);
}

interface ReleaseCandidate {
  readonly release?: SparkBuiltinRelease;
  readonly error?: unknown;
}

/**
 * Bug cause: the remote Core materializes the build-embedded Bundled into `runtime/provider/bundled` only at startup,
 * and once that directory is deleted together with the Endpoint Active during runtime, every read gets two ENOENTs and Provisioning
 * sync keeps failing until the Core restarts. Bundled is immutable for the process lifetime (an upgrade requires exiting the old process),
 * so remember this process's most recent successfully resolved Bundled by path and use it as the baseline only when files are missing; afterwards the
 * chosen candidate rebuilds Active as usual. Never write back to the Bundled path: Desktop's Bundled lives inside read-only install resources.
 * A module-level cache rather than an instance field, because an Endpoint switch creates a new Source instance that must still read the same baseline.
 * When a Worker reads the Host's Active as its Bundled, this is equivalent to the most recently read LKG.
 */
const lastValidBundledReleaseByPath = new Map<string, SparkBuiltinRelease>();

async function readBundledReleaseCandidate(filePath: string): Promise<ReleaseCandidate> {
  const key = resolve(filePath);
  const candidate = await readReleaseCandidate(filePath);
  if (candidate.release) {
    lastValidBundledReleaseByPath.set(key, candidate.release);
    return candidate;
  }
  const baseline = isFileNotFound(candidate.error)
    ? lastValidBundledReleaseByPath.get(key)
    : undefined;
  return baseline ? { release: baseline } : candidate;
}

async function readReleaseCandidate(filePath: string): Promise<ReleaseCandidate> {
  try {
    return { release: decodeSparkBuiltinRelease(JSON.parse(await readFile(filePath, "utf8"))) };
  } catch (error) {
    // Bug cause: ENOENT used to return null directly, so when both files were missing the AggregateError's error list was empty
    // and the log said only "both unavailable" with no paths. Missing is also an invalid candidate; keep the original errors for the aggregate report.
    return { error };
  }
}

function selectReleaseCandidate(
  bundled: ReleaseCandidate | null,
  active: ReleaseCandidate | null,
): SparkBuiltinRelease {
  if (
    bundled?.release &&
    active?.release &&
    bundled.release.revision === active.release.revision &&
    serializeSparkBuiltinRelease(bundled.release) !== serializeSparkBuiltinRelease(active.release)
  ) {
    // A same-revision conflict means the Active cache is stale; it must not conversely make the trusted Bundled unbootable.
    // After returning Bundled, the caller atomically replaces Active once it can write.
    return bundled.release;
  }
  const valid = [bundled?.release, active?.release].filter(
    (candidate): candidate is SparkBuiltinRelease => candidate !== undefined,
  );
  if (valid.length === 0) {
    throw new AggregateError(
      [bundled?.error, active?.error].filter((error) => error !== undefined),
      "Neither the Bundled nor the Active Built-in Release is available",
    );
  }
  return valid.reduce((newest, candidate) =>
    candidate.revision > newest.revision ? candidate : newest,
  );
}

function snapshotFromRelease(
  release: SparkBuiltinRelease,
  sourceKey: string,
): ProviderConfigLayerSnapshot {
  return Object.freeze({
    revision: `zcode-builtin:${release.revision}:${sourceKey}`,
    providers: release.config.providers,
    providerTemplates: release.config.providerTemplates,
    models: release.config.modelConfigRules,
  });
}

function signatureOf(release: SparkBuiltinRelease): string {
  return `${release.revision}:${serializeSparkBuiltinRelease(release)}`;
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
