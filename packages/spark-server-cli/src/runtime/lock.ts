import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

interface LockOwnerRecord {
  ownerToken?: string;
  pid?: number;
  processIdentity?: string;
}

// the lock and recovery-gate token this process currently holds. When the PID equals itself, only it can prove this process wrote the lock.
const heldOwnerTokens = new Set<string>();
let ownProcessIdentity: Promise<string | null | undefined> | undefined;

/** the lock this instance held is no longer at the path: missing = the lock file is gone, taken = the lock at the path belongs to another owner. */
export type DataRootLockLoss = "missing" | "taken";

export type DataRootLockInspection =
  | { state: "missing" }
  | { state: "active"; pid: number }
  | { state: "stale"; pid: number }
  | { state: "invalid" }
  | { state: "unreadable"; error: unknown };

export class DataRootLock {
  private handle: FileHandle | undefined;
  private ownerToken: string | undefined;
  public constructor(private readonly path: string) {}

  public async inspect(): Promise<DataRootLockInspection> {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return { state: "missing" };
      }
      return { state: "unreadable", error };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { state: "invalid" };
    }
    const record = toOwnerRecord(parsed);
    const pid = record.pid;
    if (pid === undefined) return { state: "invalid" };
    return (await isHolderAlive(record)) ? { state: "active", pid } : { state: "stale", pid };
  }

  public async acquire(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    if (await this.tryAcquireOnce()) return;
    const recoveryPath = `${this.path}.recovery`;
    for (let attempt = 0; attempt < 100; attempt++) {
      const observed = await this.readOwner(this.path);
      if (observed && (await isHolderAlive(observed.record))) {
        throw new Error("Another Spark Server instance is already running");
      }
      const recoveryToken = await this.tryAcquireRecoveryGate(recoveryPath);
      if (!recoveryToken) {
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
        continue;
      }
      try {
        const current = await this.readOwner(this.path);
        if (current && (await isHolderAlive(current.record))) {
          throw new Error("Another Spark Server instance is already running");
        }
        if (current) {
          await this.claimStalePath(this.path, current.raw);
        }
        if (await this.tryAcquireOnce()) return;
      } finally {
        await this.releaseOwnedPath(recoveryPath, recoveryToken);
        heldOwnerTokens.delete(recoveryToken);
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Another Spark Server instance is already running");
  }

  /**
 * returns the reason when the lock at the path is no longer the one this instance wrote: missing = file gone, taken = replaced by another owner; null when still held.
 * only these two certain proofs count; read errors (permission, I/O) cannot judge and are treated as still-held, so a transient error never makes the daemon exit.
   */
  public async readLoss(): Promise<DataRootLockLoss | null> {
    const ownerToken = this.ownerToken;
    if (!ownerToken) return null;
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error: unknown) {
      return error instanceof Error && "code" in error && error.code === "ENOENT"
        ? "missing"
        : null;
    }
    try {
      return toOwnerRecord(JSON.parse(raw)).ownerToken === ownerToken ? null : "taken";
    } catch {
      // reading incomplete content after a new owner created the lock with wx but before it finished writing likewise proves the path belongs to someone else.
      return "taken";
    }
  }

  public async release(): Promise<void> {
    await this.handle?.close().catch(() => undefined);
    this.handle = undefined;
    const token = this.ownerToken;
    this.ownerToken = undefined;
    if (token) {
      await this.releaseOwnedPath(this.path, token);
      heldOwnerTokens.delete(token);
    }
  }

  private async tryAcquireOnce(): Promise<boolean> {
    const ownerToken = randomUUID();
    let handle: FileHandle | undefined;
    try {
      const record = await createOwnerRecord(ownerToken);
      handle = await open(this.path, "wx", 0o600);
      heldOwnerTokens.add(ownerToken);
      await handle.writeFile(`${JSON.stringify(record)}\n`);
      this.handle = handle;
      this.ownerToken = ownerToken;
      return true;
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
      await handle?.close().catch(() => undefined);
      const observed = await this.readOwner(this.path);
      if (observed?.record.ownerToken === ownerToken) {
        await this.releaseOwnedPath(this.path, ownerToken);
      }
      heldOwnerTokens.delete(ownerToken);
      throw error;
    }
  }

  private async readOwner(path: string): Promise<{
    raw: string;
    record: LockOwnerRecord;
  } | null> {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch {
      return null;
    }
    try {
      return { raw, record: toOwnerRecord(JSON.parse(raw)) };
    } catch {
      return { raw, record: {} };
    }
  }

  private async tryAcquireRecoveryGate(path: string): Promise<string | null> {
    const ownerToken = randomUUID();
    let handle: FileHandle | undefined;
    try {
      const record = await createOwnerRecord(ownerToken);
      handle = await open(path, "wx", 0o600);
      heldOwnerTokens.add(ownerToken);
      await handle.writeFile(`${JSON.stringify(record)}\n`);
      await handle.close();
      return ownerToken;
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
        await handle?.close().catch(() => undefined);
        const observed = await this.readOwner(path);
        if (observed?.record.ownerToken === ownerToken) {
          await this.releaseOwnedPath(path, ownerToken);
        }
        heldOwnerTokens.delete(ownerToken);
        throw error;
      }
    } finally {
      await handle?.close().catch(() => undefined);
    }
    const observed = await this.readOwner(path);
    if (!observed || !(await isHolderAlive(observed.record))) {
      if (observed) await this.claimStalePath(path, observed.raw);
      return null;
    }
    return null;
  }

  private async claimStalePath(path: string, expectedRaw: string): Promise<void> {
    const quarantine = `${path}.stale-${process.pid}-${randomUUID()}`;
    try {
      await rename(path, quarantine);
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
    const claimedRaw = await readFile(quarantine, "utf8").catch(() => null);
    if (claimedRaw === expectedRaw) {
      await rm(quarantine, { force: true });
      return;
    }
    // when a stale observation wrongly claimed a later owner's lock, it must restore - never delete the new owner's lock.
    await rename(quarantine, path).catch(() => undefined);
  }

  private async releaseOwnedPath(path: string, ownerToken: string): Promise<void> {
    const observed = await this.readOwner(path);
    if (observed?.record.ownerToken !== ownerToken) return;
    const quarantine = `${path}.release-${process.pid}-${randomUUID()}`;
    try {
      await rename(path, quarantine);
    } catch {
      return;
    }
    const claimed = await this.readOwner(quarantine);
    if (claimed?.record.ownerToken === ownerToken) {
      await rm(quarantine, { force: true });
      return;
    }
    await rename(quarantine, path).catch(() => undefined);
  }
}

function toOwnerRecord(parsed: unknown): LockOwnerRecord {
  if (typeof parsed !== "object" || parsed === null) return {};
  const value = parsed as { ownerToken?: unknown; pid?: unknown; processIdentity?: unknown };
  return {
    ownerToken: typeof value.ownerToken === "string" ? value.ownerToken : undefined,
    pid:
      typeof value.pid === "number" && Number.isInteger(value.pid) && value.pid > 0
        ? value.pid
        : undefined,
    processIdentity: typeof value.processIdentity === "string" ? value.processIdentity : undefined,
  };
}

async function createOwnerRecord(ownerToken: string): Promise<Record<string, unknown>> {
  ownProcessIdentity ??= readProcessIdentity(process.pid);
  const processIdentity = await ownProcessIdentity;
  return {
    pid: process.pid,
    acquiredAt: Date.now(),
    ownerToken,
    ...(processIdentity ? { processIdentity } : {}),
  };
}

// Bug cause: the old logic judged liveness by PID alone (PID equals self, kill 0 success, or EPERM all counted as alive). After a container or WSL distro
// restarts, the processes are all gone while the lock file remains; the same startup order hands the new Supervisor the lock's old PID, or the old PID lands
// on another process, the stale lock is judged alive, and Supervisor reports already running and exit 1 on every start.
// liveness now checks process identity: only a matching identity is the process that wrote the lock.
async function isHolderAlive(record: LockOwnerRecord): Promise<boolean> {
  const pid = record.pid;
  if (pid === undefined) return false;
  if (pid === process.pid) {
    return record.ownerToken !== undefined && heldOwnerTokens.has(record.ownerToken);
  }
  if (record.processIdentity !== undefined) {
    const current = await readProcessIdentity(pid);
    if (current !== undefined) return current === record.processIdentity;
  }
  // a lock written by an old version has no identity field, or the platform cannot read identity, so it can only judge by PID.
  // Bug cause: kill(pid, 0) also succeeds on exited-but-unreaped processes (zombies); in containers where PID 1 does not reap children, an old-format lock
  // would be "held" by a zombie forever. On Linux, rule out zombies by process state first, then judge by PID.
  if (process.platform === "linux" && (await readProcessIdentity(pid)) === null) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: the process does not exist. EPERM: the PID belongs to another user; the lock file is 0600, readable only by the current user,
    // so the lock writer cannot be another user's process - the PID must have been reused.
    return false;
  }
}

/**
 * reads process identity. PIDs get reused; process start times do not.
 * - Linux: boot_id + /proc/<pid>/stat's starttime. A container restart keeps the kernel, so boot_id is unchanged but starttime changes;
 *   a full machine reboot changes boot_id, ruling out the coincidentally-identical-starttime case.
 * - macOS: the start time from ps output, formatted in fixed UTC.
 * null means the process does not exist; undefined means the identity is unreadable.
 */
async function readProcessIdentity(pid: number): Promise<string | null | undefined> {
  if (process.platform === "linux") {
    let stat: string;
    try {
      stat = await readFile(`/proc/${pid}/stat`, "utf8");
    } catch (error: unknown) {
      return error instanceof Error && "code" in error && error.code === "ENOENT"
        ? null
        : undefined;
    }
    // the comm field may contain spaces and parentheses; counting from after the last ")", state is field 3 and starttime field 22.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // Bug cause (ZCT-2117275161536565248): a Docker container's PID 1 is often something like `sleep infinity` that never reaps children,
    // so an abnormally dead Supervisor becomes a zombie, /proc/<pid>/stat stays and starttime never changes, and identity judgment treated it as a living lock holder -
    // every new Supervisor exit 1'd, and the device stayed unreachable until the container restarted. Zombies (Z) and dead (X) have released all fds, ports and memory,
    // cannot possibly hold the lock, and are treated as nonexistent. Node's main thread exiting ends the process, so a living Supervisor is never in either state.
    if (fields[0] === "Z" || fields[0] === "X") return null;
    const startTime = fields[19];
    if (!startTime) return undefined;
    const bootId = await readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => "");
    return `${bootId.trim()}:${startTime}`;
  }
  if (process.platform === "darwin") {
    try {
      // Bug cause: ps formats lstart in the calling process's timezone. When the lock writer and the lock checker run under different TZ (an SSH process
      // with TZ set in its shell versus a launchd-spawned Supervisor, or around a system timezone change), the same process's identity differs,
      // and a living lock holder was judged stale and taken over. Fixed to UTC, so identity depends only on the process's start time.
      const { stdout } = await execFileAsync("ps", ["-o", "lstart=", "-p", String(pid)], {
        env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      });
      return stdout.trim() || null;
    } catch (error: unknown) {
      // when ps cannot find the PID it ends with exit code 1; when ps itself is unavailable, code is a string.
      return error instanceof Error && "code" in error && typeof error.code === "number"
        ? null
        : undefined;
    }
  }
  return undefined;
}
