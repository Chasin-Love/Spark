import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { appendPluginSourceCleanupError, cleanupPluginSourceBestEffort } from "./helpers.js";

export interface ActivateDirectoryAtomicallyInput {
  authorityPath?: string;
  prepare?: (stagedPath: string) => Promise<void>;
  signal?: AbortSignal;
  sourcePath?: string;
  targetPath: string;
}

export interface ReplaceDirectoryAtomicallyInput extends ActivateDirectoryAtomicallyInput {
  sourcePath: string;
}

export interface AtomicDirectoryActivation {
  finalize: () => Promise<void>;
  rollback: () => Promise<void>;
  transactionId: string;
}

interface AtomicTransactionRecordV1 {
  stageName: string;
  version: 1;
}

interface AtomicTransactionRecordV2 {
  authorityPath?: string;
  hadTarget: boolean;
  mode: "coordinated" | "standalone";
  ownerId: string;
  ownerPid: number;
  stageName: string;
  transactionId: string;
  version: 2;
}

type AtomicTransactionRecord = AtomicTransactionRecordV1 | AtomicTransactionRecordV2;

const atomicProcessOwnerId = randomUUID();
const activeAtomicReservations = new Set<string>();
const activeAtomicTargets = new Map<
  string,
  Pick<AtomicTransactionRecordV2, "authorityPath" | "hadTarget" | "mode" | "transactionId">
>();

function getAtomicRecoveryPaths(targetPath: string): {
  backupPath: string;
  transactionPath: string;
} {
  const parent = dirname(targetPath);
  const name = basename(targetPath);
  return {
    backupPath: join(parent, `.${name}.backup`),
    transactionPath: join(parent, `.${name}.transaction.json`),
  };
}

/** Reads a complete generation of a standalone atomic file; recovery cleanup is the job of the existing write entry, and readers do not preempt the transaction.*/
export async function readStandaloneAtomicFile(targetPath: string): Promise<string> {
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(targetPath);
  let preferBackup = false;
  try {
    const transaction = JSON.parse(
      await readFile(transactionPath, "utf8"),
    ) as Partial<AtomicTransactionRecordV2>;
    preferBackup =
      transaction.version === 2 &&
      transaction.mode === "standalone" &&
      typeof transaction.ownerId === "string" &&
      Number.isSafeInteger(transaction.ownerPid) &&
      (transaction.ownerPid ?? 0) > 0 &&
      isAtomicTransactionOwnerAlive(transaction as AtomicTransactionRecordV2);
  } catch {
    // With no transaction marker, read target first; a backup left by a crash can still serve as the fallback when it is missing.
  }
  const first = preferBackup ? backupPath : targetPath;
  const second = preferBackup ? targetPath : backupPath;
  try {
    return await readFile(first, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // A writer can complete promote/finalize after the path is selected; read the other complete file only when it is missing.
    return await readFile(second, "utf8");
  }
}

type AtomicGeneration = Pick<
  AtomicTransactionRecordV2,
  "authorityPath" | "hadTarget" | "mode" | "transactionId"
>;

/** The on-disk facts each collected by the two read entries.*/
interface AtomicTargetFacts {
  /** The active transaction registered by this process, otherwise the v2 transaction record on disk.*/
  generation?: AtomicGeneration;
  /** The transaction is still held by this process or another live process.*/
  live: boolean;
  /** The transactionId of a coordinated transaction has been written into the authoritative state.*/
  committed: boolean;
  targetExists: boolean;
  backupExists: boolean;
}

interface AtomicTargetDecision {
  /** The current location of the committed generation.*/
  read: "target" | "backup";
  /** What is read is target, and there is no uncommitted transaction still in progress; only a stable target can serve as the execution root.*/
  stable: boolean;
  /** The repair action when nobody holds the transaction, executed only by the synchronous recovery entry.*/
  repair: "none" | "restore_backup" | "drop_backup" | "drop_target";
}

/**
 * The decision for an atomic transaction: both the synchronous recovery entry recoverAtomicTargetSync and the async read-only entry readAtomicTarget only collect facts and then call here.
 * Before the fix the two entries each had their own branches, and under the same disk state they read a different generation or stability (for example the writer still alive,
 * or the authoritative state committed but target missing, where the sync entry returned the non-existent target and the async entry returned the backup).
 */
function decideAtomicState(facts: AtomicTargetFacts): AtomicTargetDecision {
  const { generation, live, committed, targetExists, backupExists } = facts;
  const repair = (action: AtomicTargetDecision["repair"]) => (live ? "none" : action);
  if (committed) {
    // The authoritative state already carries this transaction: target is the new generation; when target is abnormally missing, fall back to the complete backup.
    if (targetExists || !backupExists)
      return {
        read: "target",
        stable: true,
        repair: repair(backupExists ? "drop_backup" : "none"),
      };
    return { read: "backup", stable: false, repair: repair("restore_backup") };
  }
  if (live || generation?.mode === "coordinated") {
    // Uncommitted: backup is the previous generation; with no backup, a target that already existed before the transaction began is still the previous generation.
    if (backupExists) return { read: "backup", stable: false, repair: repair("restore_backup") };
    if (generation?.hadTarget || !targetExists)
      return { read: "target", stable: !live, repair: "none" };
    // First install not yet committed: target is not a committed generation.
    return { read: "backup", stable: false, repair: repair("drop_target") };
  }
  // With no transaction, a v1 record, or a standalone transaction nobody holds: the rename itself is the commit point.
  if (targetExists || !backupExists)
    return { read: "target", stable: true, repair: backupExists ? "drop_backup" : "none" };
  return { read: "backup", stable: false, repair: "restore_backup" };
}

/** Async discovery selects only the committed generation; transaction cleanup still belongs to the install/recovery owner.*/
export async function readAtomicTarget(targetPath: string): Promise<{
  path: string;
  stable: boolean;
  files: string[];
}> {
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(targetPath);
  const files = [transactionPath];
  const transaction = await readFile(transactionPath, "utf8")
    .then((text) => parseAtomicTransaction(JSON.parse(text)))
    .catch(() => undefined);
  const active = activeAtomicTargets.get(resolve(targetPath));
  const generation = active ?? (transaction?.version === 2 ? transaction : undefined);
  let committed = false;
  if (generation?.mode === "coordinated" && generation.authorityPath) {
    const authority = await readAtomicTarget(generation.authorityPath);
    files.push(generation.authorityPath, ...authority.files);
    committed = await readFile(authority.path, "utf8")
      .then((text) => containsTransaction(JSON.parse(text), generation.transactionId))
      .catch(() => false);
  }
  const decision = decideAtomicState({
    generation,
    live:
      Boolean(active) || (transaction?.version === 2 && isAtomicTransactionOwnerAlive(transaction)),
    committed,
    targetExists: await pathExists(targetPath),
    backupExists: await pathExists(backupPath),
  });
  // backup is only a pre-commit read view, and must not become the execution root in cwd, environment variables or commands.
  return {
    path: decision.read === "backup" ? backupPath : targetPath,
    stable: decision.stable,
    files,
  };
}

export function recoverAtomicTargetSync(targetPath: string): string {
  const parent = dirname(targetPath);
  const name = basename(targetPath);
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(targetPath);
  const active = activeAtomicTargets.get(resolve(targetPath));

  let transaction: AtomicTransactionRecord | undefined;
  try {
    transaction = parseAtomicTransaction(JSON.parse(readFileSync(transactionPath, "utf8")));
  } catch {
    transaction = undefined;
  }
  const generation = active ?? (transaction?.version === 2 ? transaction : undefined);
  // The marker only shows that the transaction has begun, and cannot prove that the writer has exited. Ordinary overview/discovery
  // If the read recovers a transaction that is still active, it would take away the rollback backup, and even delete the writer's staging.
  const live =
    Boolean(active) || (transaction?.version === 2 && isAtomicTransactionOwnerAlive(transaction));
  const decision = decideAtomicState({
    generation,
    live,
    committed:
      generation?.mode === "coordinated" &&
      typeof generation.authorityPath === "string" &&
      authorityContainsTransactionSync(generation.authorityPath, generation.transactionId),
    targetExists: existsSync(targetPath),
    backupExists: existsSync(backupPath),
  });
  if (live) return decision.read === "backup" ? backupPath : targetPath;

  if (decision.repair === "drop_backup") rmSync(backupPath, { force: true, recursive: true });
  if (decision.repair === "drop_target" || decision.repair === "restore_backup")
    rmSync(targetPath, { force: true, recursive: true });
  if (decision.repair === "restore_backup") renameSync(backupPath, targetPath);
  if (transaction?.stageName.startsWith(`.${name}.stage-`)) {
    rmSync(join(parent, transaction.stageName), { force: true, recursive: true });
  }
  rmSync(transactionPath, { force: true });
  return targetPath;
}

function isAtomicTransactionOwnerAlive(transaction: AtomicTransactionRecordV2): boolean {
  if (transaction.ownerPid === process.pid) {
    return transaction.ownerId === atomicProcessOwnerId;
  }
  try {
    process.kill(transaction.ownerPid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function authorityContainsTransactionSync(authorityPath: string, transactionId: string): boolean {
  const readableAuthorityPath = recoverAtomicTargetSync(authorityPath);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(readableAuthorityPath, "utf8")) as unknown;
  } catch {
    return false;
  }
  return containsTransaction(value, transactionId);
}

function containsTransaction(value: unknown, transactionId: string): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    if (!Array.isArray(current) && "cacheTransactionId" in current) {
      const record = current as { cacheTransactionId?: unknown };
      if (record.cacheTransactionId === transactionId) return true;
    }
    pending.push(...(Array.isArray(current) ? current : Object.values(current)));
  }
  return false;
}

async function writeAtomicTransaction(
  targetPath: string,
  stagePath: string,
  input: Pick<AtomicTransactionRecordV2, "authorityPath" | "hadTarget" | "mode" | "transactionId">,
): Promise<void> {
  const { transactionPath } = getAtomicRecoveryPaths(targetPath);
  const record: AtomicTransactionRecordV2 = {
    ...(input.authorityPath ? { authorityPath: resolve(input.authorityPath) } : {}),
    hadTarget: input.hadTarget,
    mode: input.mode,
    ownerId: atomicProcessOwnerId,
    ownerPid: process.pid,
    stageName: basename(stagePath),
    transactionId: input.transactionId,
    version: 2,
  };
  try {
    // An in-process reservation cannot cover multi-process writers such as CLI/Desktop.
    // The marker must be created exclusively, to prevent a second process from overwriting the owner and rollback snapshot of a still-live transaction.
    await writeFile(transactionPath, `${JSON.stringify(record)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Atomic directory activation is already active: ${targetPath}`, {
        cause: error,
      });
    }
    throw error;
  }
}

export async function replaceDirectoryAtomically(
  input: ReplaceDirectoryAtomicallyInput,
): Promise<void> {
  const activation = await activateDirectoryAtomically(input);
  await activation.finalize();
}

export async function activateDirectoryAtomically(
  input: ActivateDirectoryAtomicallyInput,
): Promise<AtomicDirectoryActivation> {
  throwIfAborted(input.signal);
  const parent = dirname(input.targetPath);
  const name = basename(input.targetPath);
  await mkdir(parent, { recursive: true });
  recoverAtomicTargetSync(input.targetPath);
  const stagingContainer = await mkdtemp(join(parent, `.${name}.stage-`));
  const stagedPath = join(stagingContainer, "content");
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(input.targetPath);
  const targetKey = resolve(input.targetPath);
  const transactionId = randomUUID();
  let targetMoved = false;
  let committed = false;
  let transactionWritten = false;
  let ownershipActive = false;
  let reservationActive = false;

  try {
    // A fixed backup/marker can only support a single writer. Allowing a second activation to
    // overwrite the in-memory owner would delete the first transaction's marker during failure cleanup, and in the end make the rollback lose its snapshot.
    if (activeAtomicReservations.has(targetKey) || activeAtomicTargets.has(targetKey)) {
      throw new Error(`Atomic directory activation is already active: ${input.targetPath}`);
    }
    activeAtomicReservations.add(targetKey);
    reservationActive = true;
    // A URL/settings marketplace has only a normalized manifest and no copyable source tree;
    // it still needs to reuse the same authority generation and rollback, and cannot fall back to overwriting the active file directly.
    if (input.sourcePath) {
      await cp(input.sourcePath, stagedPath, { force: true, recursive: true });
    } else {
      await mkdir(stagedPath, { recursive: true });
    }
    await input.prepare?.(stagedPath);
    throwIfAborted(input.signal);

    // The old flow did rm target first and then cp, so a copy failure or cancellation after the download would delete the last usable cache.
    // The commit point is entered only after staging is completely prepared; the rename/state write after the commit point finishes and no longer responds to cancellation.
    const hadTarget = await pathExists(input.targetPath);
    activeAtomicTargets.set(targetKey, {
      ...(input.authorityPath ? { authorityPath: resolve(input.authorityPath) } : {}),
      hadTarget,
      mode: input.authorityPath ? "coordinated" : "standalone",
      transactionId,
    });
    ownershipActive = true;
    await writeAtomicTransaction(input.targetPath, stagingContainer, {
      ...(input.authorityPath ? { authorityPath: input.authorityPath } : {}),
      hadTarget,
      mode: input.authorityPath ? "coordinated" : "standalone",
      transactionId,
    });
    transactionWritten = true;
    if (hadTarget) {
      await rename(input.targetPath, backupPath);
      targetMoved = true;
    }
    try {
      await rename(stagedPath, input.targetPath);
      committed = true;
    } catch (error) {
      if (targetMoved && !(await pathExists(input.targetPath))) {
        try {
          await rename(backupPath, input.targetPath);
          targetMoved = false;
        } catch (rollbackError) {
          throw appendPluginSourceCleanupError(error, rollbackError);
        }
      }
      await cleanupPluginSourceBestEffort(async () => {
        await rm(transactionPath, { force: true });
      });
      transactionWritten = false;
      activeAtomicTargets.delete(targetKey);
      ownershipActive = false;
      throw error;
    }
    await cleanupPluginSourceBestEffort(async () => {
      await rm(stagingContainer, { force: true, recursive: true });
    });
    let settled = false;
    return {
      finalize: async () => {
        if (settled) return;
        settled = true;
        try {
          if (targetMoved) {
            // The backup is deleted only after the authoritative state is on disk with the same transactionId.
            await cleanupPluginSourceBestEffort(async () => {
              await rm(backupPath, { force: true, recursive: true });
            });
          }
          await cleanupPluginSourceBestEffort(async () => {
            await rm(transactionPath, { force: true });
          });
        } finally {
          activeAtomicTargets.delete(targetKey);
          activeAtomicReservations.delete(targetKey);
          ownershipActive = false;
          reservationActive = false;
        }
      },
      rollback: async () => {
        if (settled) return;
        try {
          // If a later plugin or installed-state write of the dependency closure fails, the activated directory is undone.
          await rm(input.targetPath, { force: true, recursive: true });
          if (targetMoved) await rename(backupPath, input.targetPath);
          await cleanupPluginSourceBestEffort(async () => {
            await rm(transactionPath, { force: true });
          });
          settled = true;
        } finally {
          activeAtomicTargets.delete(targetKey);
          activeAtomicReservations.delete(targetKey);
          ownershipActive = false;
          reservationActive = false;
        }
      },
      transactionId,
    };
  } finally {
    if (!committed) {
      await cleanupPluginSourceBestEffort(async () => {
        await rm(stagingContainer, { force: true, recursive: true });
      });
      if (transactionWritten && !targetMoved) {
        await cleanupPluginSourceBestEffort(async () => {
          await rm(transactionPath, { force: true });
        });
      }
      if (ownershipActive) activeAtomicTargets.delete(targetKey);
      if (reservationActive) activeAtomicReservations.delete(targetKey);
    }
  }
}

export async function writeFileAtomically(path: string, data: string | Uint8Array): Promise<void> {
  const parent = dirname(path);
  const name = basename(path);
  await mkdir(parent, { recursive: true });
  recoverAtomicTargetSync(path);
  const temporaryPath = join(parent, `.${name}.stage-${randomUUID()}`);
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(path);
  const transactionId = randomUUID();
  let targetMoved = false;
  let committed = false;
  try {
    await writeFile(temporaryPath, data);
    try {
      // POSIX can atomically replace a file in the same directory directly, without creating a window where target is missing.
      // If Windows refuses to overwrite an existing target, it then enters the recoverable path with a deterministic backup.
      await rename(temporaryPath, path);
      committed = true;
      return;
    } catch (replaceError) {
      if (!(await pathExists(path))) throw replaceError;
    }
    await writeAtomicTransaction(path, temporaryPath, {
      hadTarget: true,
      mode: "standalone",
      transactionId,
    });
    await rename(path, backupPath);
    targetMoved = true;
    try {
      await rename(temporaryPath, path);
      committed = true;
    } catch (error) {
      if (targetMoved && !(await pathExists(path))) {
        try {
          await rename(backupPath, path);
          targetMoved = false;
        } catch (rollbackError) {
          throw appendPluginSourceCleanupError(error, rollbackError);
        }
      }
      throw error;
    }
  } finally {
    await cleanupPluginSourceBestEffort(async () => {
      await rm(temporaryPath, { force: true });
    });
    if (committed && targetMoved) {
      await cleanupPluginSourceBestEffort(async () => {
        await rm(backupPath, { force: true });
      });
    }
    if (committed || !targetMoved) {
      await cleanupPluginSourceBestEffort(async () => {
        await rm(transactionPath, { force: true });
      });
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error("Plugin operation cancelled");
  error.name = "AbortError";
  throw error;
}

function parseAtomicTransaction(value: unknown): AtomicTransactionRecord | undefined {
  const parsed = value as Partial<AtomicTransactionRecord>;
  if (typeof parsed !== "object" || parsed === null) return undefined;
  if (parsed.version === 1 && typeof parsed.stageName === "string") {
    return { stageName: parsed.stageName, version: 1 };
  } else if (
    parsed.version === 2 &&
    typeof parsed.stageName === "string" &&
    typeof parsed.transactionId === "string" &&
    typeof parsed.ownerId === "string" &&
    Number.isSafeInteger(parsed.ownerPid) &&
    (parsed.ownerPid ?? 0) > 0 &&
    typeof parsed.hadTarget === "boolean" &&
    (parsed.mode === "coordinated" || parsed.mode === "standalone") &&
    (parsed.authorityPath === undefined || typeof parsed.authorityPath === "string")
  ) {
    return parsed as AtomicTransactionRecordV2;
  }
  return undefined;
}

/**
 * Discovery reads a complete version; it does not take over a still-active install transaction.
 * The leftovers of a dead transaction are recovered into target before returning: the path from discovery is held by the session for a long time,
 * and if the backup were returned directly, a later recovery triggered by describe/install would rename it to target, and the Skill/Hook paths in the session would immediately hit ENOENT.
 */
export async function resolveAtomicReadPath(targetPath: string): Promise<string> {
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(targetPath);
  let transaction: AtomicTransactionRecord | undefined;
  try {
    transaction = parseAtomicTransaction(JSON.parse(await readFile(transactionPath, "utf8")));
  } catch {
    transaction = undefined;
  }
  const live =
    activeAtomicTargets.get(resolve(targetPath)) ??
    (transaction?.version === 2 && isAtomicTransactionOwnerAlive(transaction)
      ? transaction
      : undefined);
  if (live) {
    let committed = false;
    if (live.mode === "coordinated" && live.authorityPath) {
      try {
        committed = containsTransaction(
          JSON.parse(await readStandaloneAtomicFile(live.authorityPath)),
          live.transactionId,
        );
      } catch {
        committed = false;
      }
    }
    if (committed) return targetPath;
    if (await pathExists(backupPath)) return backupPath;
    return live.hadTarget && (await pathExists(targetPath)) ? targetPath : backupPath;
  }
  // Normally there are no leftovers and recovery is not entered; only crash leftovers go through the same synchronous recovery as describe/activation.
  if (!transaction && !(await pathExists(backupPath))) return targetPath;
  // Recovery internally checks for an active transaction once more: a writer started after the async check will not have its backup taken away.
  return recoverAtomicTargetSync(targetPath);
}
