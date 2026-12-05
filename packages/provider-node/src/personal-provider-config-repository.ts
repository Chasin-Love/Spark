import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  ModelConfigRules,
  ProviderConfigMap,
  type PersonalProviderConfigRepository,
  type ProviderConfigLayerSnapshot,
  type ProviderConfigLayerUpdate,
} from "@spark/provider";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import {
  decodeProviderConfigFile,
  encodeProviderConfigFile,
} from "./provider-config-file-codec.js";

export interface NodePersonalProviderConfigRepositoryOptions {
  readonly filePath: string;
  /** Protects the final write inside the config lock; cross-file callers own consistent lock ordering and must not re-acquire the config lock. */
  readonly commitGuard?: (write: () => Promise<void>) => Promise<void>;
  readonly importLegacy?: () => Promise<ProviderConfigLayerUpdate | null>;
  readonly onRecovery?: (event: PersonalProviderConfigRecoveryEvent) => void;
  readonly onPollingError?: (error: unknown) => void;
  readonly pollingIntervalMs?: number | false;
}

export interface PersonalProviderConfigRecoveryEvent {
  readonly error: unknown;
}

const FIRST_READ_RETRIES = 4;
const FIRST_READ_RETRY_DELAY_MS = 150;

export class NodePersonalProviderConfigRepository implements PersonalProviderConfigRepository {
  readonly #filePath: string;
  readonly #commitGuard?: (write: () => Promise<void>) => Promise<void>;
  readonly #importLegacy?: () => Promise<ProviderConfigLayerUpdate | null>;
  readonly #onRecovery?: (event: PersonalProviderConfigRecoveryEvent) => void;
  readonly #onPollingError?: (error: unknown) => void;
  readonly #pollingIntervalMs: number | false;
  readonly #listeners = new Set<(reason: string) => void>();
  #pollingTimer: ReturnType<typeof setTimeout> | null = null;
  #pollingInFlight = false;
  #writeGeneration = 0;
  #pollingErrorActive = false;
  #observedRevision: string | null = null;
  // Spark 47a: last config that was read fine. A short read error keeps it instead of starting empty.
  #lastGood: ProviderConfigLayerSnapshot | null = null;
  #disposed = false;

  constructor(options: NodePersonalProviderConfigRepositoryOptions) {
    if (!options.filePath.trim()) throw new Error("Personal Provider Config filePath cannot be empty");
    this.#filePath = options.filePath;
    this.#commitGuard = options.commitGuard;
    this.#importLegacy = options.importLegacy;
    this.#onRecovery = options.onRecovery;
    this.#onPollingError = options.onPollingError;
    this.#pollingIntervalMs = options.pollingIntervalMs ?? 1_000;
    if (this.#pollingIntervalMs !== false && this.#pollingIntervalMs <= 0) {
      throw new Error("Personal Provider Config pollingIntervalMs must be greater than 0");
    }
  }

  async read(): Promise<ProviderConfigLayerSnapshot> {
    this.#assertNotDisposed();
    try {
      const snapshot = await this.#readCurrent();
      this.#lastGood = snapshot;
      this.#observedRevision ??= snapshot.revision;
      await this.#saveDiskCopy();
      return snapshot;
    } catch (error) {
      // Spark R1: with no last-good copy yet, a read failure must not become "no providers".
      // Try again a few times (a lock or antivirus scan is usually gone in a moment) before degrading.
      if (!this.#lastGood) {
        for (let attempt = 0; attempt < FIRST_READ_RETRIES; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, FIRST_READ_RETRY_DELAY_MS));
          try {
            const snapshot = await this.#readCurrent();
            this.#lastGood = snapshot;
            this.#observedRevision ??= snapshot.revision;
            return snapshot;
          } catch {
            // keep trying, then fall through to the degraded path below
          }
        }
      }
      const snapshot = await this.#recoverInvalidFile(error);
      this.#observedRevision ??= snapshot.revision;
      return snapshot;
    } finally {
      this.#ensurePolling();
    }
  }

  async update(
    transform: (current: ProviderConfigLayerSnapshot) => ProviderConfigLayerUpdate,
  ): Promise<ProviderConfigLayerSnapshot> {
    this.#assertNotDisposed();
    try {
      const snapshot = await withFileLock(this.#filePath, async () => {
        const current = await this.#readLocked();
        const next = transform(current);
        const update = Object.freeze({
          providers: next.providers,
          models: next.models,
          providerOrder: next.providerOrder,
          defaultModelSelection: next.defaultModelSelection,
        });
        const committed = await this.#writeLocked(update);
        const snapshot = snapshotFromUpdate(committed);
        // An atomic write may emit multiple filesystem events. After the write completes, record the content version first,
        // so polling that later reads the same version does not publish another invalidation notice.
        this.#observedRevision = snapshot.revision;
        this.#lastGood = snapshot;
        return snapshot;
      });
      this.#emit("updated");
      return snapshot;
    } finally {
      this.#ensurePolling();
    }
  }

  onDidChange(listener: (reason: string) => void): () => void {
    this.#assertNotDisposed();
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#pollingTimer) clearTimeout(this.#pollingTimer);
    this.#pollingTimer = null;
    this.#listeners.clear();
  }

  async #readCurrent(): Promise<ProviderConfigLayerSnapshot> {
    // Multiple read-only processes also contend for the exclusive lock; slow IO would amplify polling into lock timeouts.
    // The canonical file is atomically replaced via a same-directory temp file, so pure reads directly observe the committed whole document.
    const file = await readJsonFileIfExists(this.#filePath);
    if (file === null && !this.#importLegacy) return snapshotFromUpdate(emptyUpdate());
    if (file !== null) {
      const update = decodeProviderConfigFile(file.value);
      if (JSON.stringify(file.value) === JSON.stringify(encodeProviderConfigFile(update))) {
        return snapshotFromUpdate(update);
      }
    }
    // Import and normalization still write to disk. After taking the lock you must re-read; never overwrite another writer with pre-lock content.
    return withFileLock(this.#filePath, () => this.#readLocked());
  }

  async #readLocked(): Promise<ProviderConfigLayerSnapshot> {
    const file = await readJsonFileIfExists(this.#filePath);
    if (file === null) {
      const imported = await this.#importLegacy?.();
      const update = imported ?? emptyUpdate();
      if (imported) return snapshotFromUpdate(await this.#writeLocked(update));
      return snapshotFromUpdate(update);
    }

    const update = decodeProviderConfigFile(file.value);
    const encoded = encodeProviderConfigFile(update);
    if (JSON.stringify(file.value) !== JSON.stringify(encoded)) {
      await this.#writeLocked(update);
    }
    return snapshotFromUpdate(update);
  }

  async #writeLocked(update: ProviderConfigLayerUpdate): Promise<ProviderConfigLayerUpdate> {
    // Rules and the default selection are written through the same entry; strictly validate the whole result first rather than discovering an overreaching source/bad value after it lands on disk.
    // Compute the version from the same canonical form used for reads, so outer rule key order doesn't make a "successfully written" version read back changed.
    const canonical = decodeProviderConfigFile(encodeProviderConfigFile(update));
    const encoded = encodeProviderConfigFile(canonical);
    const write = () =>
      atomicWritePrivateTextFile(this.#filePath, JSON.stringify(encoded, null, 2));
    // Cross-file lifetime must not be checked only before waiting on the config lock, or after recovery it would still write config first and report expiry later.
    // The config lock is already held here; the caller's commit guard takes the related resource lock and validates and persists inside it.
    if (this.#commitGuard) await this.#commitGuard(write);
    else await write();
    this.#writeGeneration += 1;
    return canonical;
  }

  async #readPollingSnapshot(): Promise<ProviderConfigLayerSnapshot> {
    const file = await readJsonFileIfExists(this.#filePath);
    if (file === null) return snapshotFromUpdate(emptyUpdate());
    return snapshotFromUpdate(decodeProviderConfigFile(file.value));
  }

  async #recoverInvalidFile(error: unknown): Promise<ProviderConfigLayerSnapshot> {
    // An invalid canonical file must be kept as-is, never backed up and overwritten with empty config; this process only degrades to
    // an in-memory empty Overlay and waits for the user to fix the original file.
    this.#reportRecovery({ error });
    if (this.#lastGood) return this.#lastGood;
    // Spark: after a restart there is no in-memory copy, so fall back to the last readable copy kept next to the file.
    const fromDisk = await this.#readDiskCopy();
    if (fromDisk) {
      this.#lastGood = fromDisk;
      return fromDisk;
    }
    return snapshotFromUpdate(emptyUpdate());
  }

  /** Best effort: keep the last readable provider config next to the file (same private permissions). Never throws. */
  async #saveDiskCopy(): Promise<void> {
    try {
      const text = await readFile(this.#filePath, "utf8");
      const target = lastGoodProviderConfigPath(this.#filePath);
      try {
        if ((await readFile(target, "utf8")) === text) return;
      } catch {
        // no copy yet
      }
      await atomicWritePrivateTextFile(target, text);
    } catch {
      // The copy is an extra safety net only and must never change how a readable file loads.
    }
  }

  async #readDiskCopy(): Promise<ProviderConfigLayerSnapshot | null> {
    try {
      const text = await readFile(lastGoodProviderConfigPath(this.#filePath), "utf8");
      return snapshotFromUpdate(decodeProviderConfigFile(JSON.parse(text) as unknown));
    } catch {
      return null;
    }
  }

  #reportRecovery(event: PersonalProviderConfigRecoveryEvent): void {
    try {
      this.#onRecovery?.(Object.freeze(event));
    } catch {
      // Observation callbacks are not config facts and must not conversely block recovery.
    }
  }

  #ensurePolling(): void {
    // While a poll is in flight the timer is already cleared; an explicit read/update's finally must not enqueue a second round.
    if (
      this.#pollingIntervalMs === false ||
      this.#pollingTimer ||
      this.#pollingInFlight ||
      this.#disposed
    )
      return;
    this.#pollingTimer = setTimeout(() => {
      this.#pollingTimer = null;
      void this.#pollOnce();
    }, this.#pollingIntervalMs);
    this.#pollingTimer.unref?.();
  }

  async #pollOnce(): Promise<void> {
    this.#pollingInFlight = true;
    const writeGeneration = this.#writeGeneration;
    try {
      const snapshot = await this.#readPollingSnapshot();
      // Without the read lock, an old poll may return after this process's save; discard it to avoid version regression and duplicate notices.
      if (writeGeneration !== this.#writeGeneration) return;
      this.#pollingErrorActive = false;
      this.#lastGood = snapshot;
      if (this.#disposed || snapshot.revision === this.#observedRevision) return;
      this.#observedRevision = snapshot.revision;
      this.#emit("poll-changed");
    } catch (error) {
      // A successful save also voids an old poll's failure; never publish a stale read's failure after the newer version.
      if (this.#disposed || writeGeneration !== this.#writeGeneration) return;
      if (!this.#pollingErrorActive) {
        this.#pollingErrorActive = true;
        try {
          this.#onPollingError?.(error);
        } catch {
          // Observation callbacks must not conversely block the next self-healing round.
        }
        this.#emit("poll-error");
      }
    } finally {
      this.#pollingInFlight = false;
      this.#ensurePolling();
    }
  }

  #emit(reason: string): void {
    if (this.#disposed) return;
    for (const listener of this.#listeners) listener(reason);
  }

  #assertNotDisposed(): void {
    if (this.#disposed) throw new Error("NodePersonalProviderConfigRepository is already disposed");
  }
}

export function lastGoodProviderConfigPath(filePath: string): string {
  return `${filePath}.last-good`;
}

export function createNodePersonalProviderConfigRepository(
  options: NodePersonalProviderConfigRepositoryOptions,
): NodePersonalProviderConfigRepository {
  return new NodePersonalProviderConfigRepository(options);
}

async function readJsonFileIfExists(filePath: string): Promise<{ readonly value: unknown } | null> {
  try {
    const text = await readFile(filePath, "utf8");
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    if (isFileNotFound(error)) return null;
    throw error;
  }
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function emptyUpdate(): ProviderConfigLayerUpdate {
  return Object.freeze({
    providers: ProviderConfigMap.empty(),
    models: ModelConfigRules.empty(),
    providerOrder: [],
  });
}

function snapshotFromUpdate(update: ProviderConfigLayerUpdate): ProviderConfigLayerSnapshot {
  const content = JSON.stringify(encodeProviderConfigFile(update));
  return Object.freeze({
    revision: createHash("sha256").update(content).digest("hex"),
    providers: update.providers,
    models: update.models,
    // The snapshot must match the on-disk content for the revision; padding empty arrays would make files without declared ordering falsely report changes under CAS.
    providerOrder: update.providerOrder,
    defaultModelSelection: update.defaultModelSelection,
  });
}
