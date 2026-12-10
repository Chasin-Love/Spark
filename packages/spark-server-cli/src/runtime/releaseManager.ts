import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createServiceLogger } from "@spark/services/node";
import { withFileLock } from "@spark/shared/node";
import {
  releaseManifestSchema,
  SERVER_CREDENTIAL_FORMAT,
  type ReleaseManifest,
} from "../contracts.js";
import type { ServerLayout } from "./paths.js";
import { ensureServerInstallOwnership } from "./installationOwnership.js";

const PRUNING_PREFIX = ".pruning-";
const log = createServiceLogger("server-release-manager");

interface UpdateTransaction {
  previous: ReleaseManifest | null;
}

async function renameWithWindowsRetry(temporary: string, path: string): Promise<void> {
  // concurrent writes each hold a unique temp file, but when renames replace the same target, Windows
  // briefly leaves the target in a replacing state and the later rename reports EPERM (POSIX atomic replace has no such race).
  // semantically, concurrent writes already allow "later overwrites earlier", so a bounded backoff retry on EPERM/EBUSY converges;
  // POSIX hosts never trigger the retry and behave unchanged.
  const maxAttempts = process.platform === "win32" ? 5 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temporary, path);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (attempt >= maxAttempts || (code !== "EPERM" && code !== "EBUSY")) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
    }
  }
}

async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  // two lifecycle operations in one process may write the same temp file in the same millisecond, and the first rename to finish
  // makes the other write fail ENOENT. A random suffix gives every atomic write its own temp path.
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await renameWithWindowsRetry(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export class ReleaseManager {
  public constructor(private readonly layout: ServerLayout) {}

  public async ensure(): Promise<void> {
    await Promise.all([
      mkdir(this.layout.serverRoot, { recursive: true, mode: 0o700 }),
      mkdir(this.layout.releasesDir, { recursive: true, mode: 0o700 }),
      mkdir(this.layout.runDir, { recursive: true, mode: 0o700 }),
    ]);
    await ensureServerInstallOwnership(this.layout);
  }

  public async beginUpdate(previous: ReleaseManifest | null): Promise<void> {
    await atomicWriteJson(this.layout.updateTransactionFile, { previous });
  }

  public async completeUpdate(): Promise<void> {
    await rm(this.layout.updateTransactionFile, { force: true });
  }

  public async applyPendingWithTransaction(
    previous: ReleaseManifest | null,
  ): Promise<ReleaseManifest> {
    await this.beginUpdate(previous);
    return await this.applyPending();
  }

  public async recoverInterruptedUpdate(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.layout.updateTransactionFile, "utf8");
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    let transaction: UpdateTransaction;
    try {
      const parsed = JSON.parse(raw) as { previous?: unknown };
      transaction = {
        previous: parsed.previous === null ? null : releaseManifestSchema.parse(parsed.previous),
      };
    } catch (error: unknown) {
      throw new Error(`Update transaction is invalid: ${this.layout.updateTransactionFile}`, {
        cause: error,
      });
    }
    // applyPending switches current first, then deletes pending; if the process exits before Core is ready,
    // current may point at a release that never started successfully.
    // on startup, restore the in-transaction old pointer first; if recovery fails, keep the marker so later startups stay fail-closed.
    await this.restoreCurrent(transaction.previous);
    await this.completeUpdate();
  }

  public async readCurrent(): Promise<ReleaseManifest | null> {
    return await this.readManifest(this.layout.currentFile);
  }

  public async readCurrentForExecution(): Promise<ReleaseManifest | null> {
    const manifest = await this.readCurrent();
    if (!manifest) return null;
    // every write path of current.json validates releaseDir, but local leftovers or external tampering can still
    // hand the startup side an out-of-bounds pointer. Re-validate the boundary before executing Core, so reading recovery/update metadata is not mistaken for execution authorization.
    await this.assertReleaseDir(manifest);
    return manifest;
  }

  public async readPending(): Promise<ReleaseManifest | null> {
    return await this.readManifest(this.layout.pendingFile);
  }

  public async removePending(): Promise<void> {
    await rm(this.layout.pendingFile, { force: true });
  }

  /**
 * the marker is valid only while releaseId equals current.json: a later upgrade or failed rollback to another release
 * voids it naturally, and readers need no extra cleanup timing.
   */
  public async markDowngrade(target: ReleaseManifest, fromVersion: string): Promise<void> {
    await atomicWriteJson(this.layout.downgradeMarkerFile, {
      releaseId: target.releaseId,
      fromVersion,
    });
  }

  public async writePending(manifest: ReleaseManifest): Promise<void> {
    const parsed = releaseManifestSchema.parse({
      ...manifest,
      releaseDir: resolve(manifest.releaseDir),
    });
    await this.assertReleaseDir(parsed);
    await atomicWriteJson(this.layout.pendingFile, parsed);
  }

  public async applyPending(): Promise<ReleaseManifest> {
    const pending = await this.readPending();
    if (!pending) {
      throw new Error("No pending release is prepared");
    }
    await this.assertReleaseDir(pending);
    await this.assertCredentialCompatibility(pending);
    await atomicWriteJson(this.layout.currentFile, pending);
    await rm(this.layout.pendingFile, { force: true });
    return pending;
  }

  public async restoreCurrent(manifest: ReleaseManifest | null): Promise<void> {
    if (manifest) {
      await this.assertReleaseDir(manifest);
      await this.assertCredentialCompatibility(manifest);
      await atomicWriteJson(this.layout.currentFile, manifest);
      return;
    }
    await rm(this.layout.currentFile, { force: true });
  }

  private async assertCredentialCompatibility(manifest: ReleaseManifest): Promise<void> {
    // old releases only read the shared library; rollback protection keeps checking the shared library, and Server's own library does not change that judgment.
    const filePath = this.layout.sharedCredentialsFile;
    await withFileLock(filePath, async () => {
      const raw = await readFile(filePath, "utf8").catch((error) => {
        if ((error as { code?: string }).code === "ENOENT") return "";
        throw error;
      });
      if (!raw.includes("enc:v2:")) return;
      const metadata = await readFile(join(manifest.releaseDir, "runtime", "package.json"), "utf8")
        .then((value) => JSON.parse(value) as { zcodeCredentialFormat?: unknown })
        .catch(() => null);
      if (metadata?.zcodeCredentialFormat === SERVER_CREDENTIAL_FORMAT) return;
      // the old version treated unknown ciphertext as a token and cleared the account after a 401. Keep the scene and refuse to degrade instead.
      throw Object.assign(
        new Error(
          "Cannot roll back to a release that cannot read current encrypted credentials. Credentials are preserved; use a compatible release to recover.",
        ),
        {
          code: "CREDENTIAL_ROLLBACK_INCOMPATIBLE",
        },
      );
    });
  }

  /**
 * after a successful generational update, reclaim old releases, keeping only current, the replaced previous, and directories referenced by pending.
 * Bug cause: every version update added one full release (about 300MB+ extracted), never reclaimed before,
 * so remote disk grew linearly with versions. The caller must hold update.lock, with pointer switch and daemon settling both complete;
 * this method judges generation change by the on-disk current.json - no reclamation without a change (first install, reinstalling the same release).
   */
  public async pruneReleases(previous: ReleaseManifest | null): Promise<void> {
    const current = await this.readCurrent();
    if (!current || !previous) return;
    const pending = await this.readPending();
    const currentName = await this.releaseDirName(current);
    const previousName = await this.releaseDirName(previous);
    if (currentName === previousName) return;
    const retained = new Set([currentName, previousName]);
    if (pending) retained.add(await this.releaseDirName(pending));
    for (const entry of await readdir(this.layout.releasesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const entryPath = join(this.layout.releasesDir, entry.name);
      try {
        if (entry.name.startsWith(PRUNING_PREFIX)) {
          await rm(entryPath, { recursive: true, force: true });
          continue;
        }
        if (entry.name.startsWith(".") || retained.has(entry.name)) continue;
        // rename to a hidden name before deleting: an interruption leaves only .pruning-* behind, never a
        // releases/<id> half-directory without integrity records, which would make a later reinstall of the same release judged a conflict by promote.
        const pruningPath = join(
          this.layout.releasesDir,
          `${PRUNING_PREFIX}${entry.name}-${randomUUID()}`,
        );
        await rename(entryPath, pruningPath);
        await rm(pruningPath, { recursive: true, force: true });
        log.info("pruned inactive release", { releaseId: entry.name });
      } catch (error: unknown) {
        // reclamation is only wrap-up: a single failure like an occupied Windows directory must not turn a successful update into a failure.
        log.warn("failed to prune inactive release", { releaseId: entry.name, error });
      }
    }
  }

  /** resolves the releases/ direct child directory a manifest points to; throws when the boundary cannot be proven, and the caller abandons the whole reclamation. */
  private async releaseDirName(manifest: ReleaseManifest): Promise<string> {
    const releaseDir = resolve(manifest.releaseDir);
    const canonicalReleaseDir = await realpath(releaseDir).catch(() => releaseDir);
    const canonicalReleasesDir = await realpath(this.layout.releasesDir).catch(() =>
      resolve(this.layout.releasesDir),
    );
    const name = relative(canonicalReleasesDir, canonicalReleaseDir);
    if (!name || name.startsWith(".") || name.includes(sep) || isAbsolute(name)) {
      throw new Error(`Release directory is not a direct child of releases: ${releaseDir}`);
    }
    return name;
  }

  private async readManifest(path: string): Promise<ReleaseManifest | null> {
    try {
      const raw = await readFile(path, "utf8");
      return releaseManifestSchema.parse(JSON.parse(raw));
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  private async assertReleaseDir(manifest: ReleaseManifest): Promise<void> {
    const releaseDir = resolve(manifest.releaseDir);
    // the canonical server root resolves symlinks like /var to physical paths, but an old manifest
    // may still store an alias path. Canonicalize when validating the boundary too, so a legal historical release is not misjudged as out of bounds.
    const canonicalReleaseDir = await realpath(releaseDir).catch(() => releaseDir);
    const canonicalReleasesDir = await realpath(this.layout.releasesDir).catch(() =>
      resolve(this.layout.releasesDir),
    );
    if (
      !canonicalReleaseDir.startsWith(
        `${canonicalReleasesDir}${process.platform === "win32" ? "\\" : "/"}`,
      )
    ) {
      throw new Error("Release directory must be inside the server releases directory");
    }
    const releaseStat = await stat(releaseDir).catch(() => null);
    if (!releaseStat?.isDirectory()) {
      throw new Error(`Release directory does not exist: ${releaseDir}`);
    }
  }
}
