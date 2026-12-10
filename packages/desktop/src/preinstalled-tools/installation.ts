import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import {
  preinstalledToolInstallationSchema,
  type PreinstalledToolManifest,
  type PreinstalledToolState,
  type PreinstalledToolError,
  type PreinstalledToolInstallation,
  type PreinstalledToolEntry,
} from "@spark/shared/preinstalled-tools";
import type { resolvePreinstalledToolPaths } from "@spark/shared/preinstalled-tools/node";
import type { createServiceLogger, HostApiNetworkTransport } from "@spark/services/node";
import {
  extractPreinstalledArchive,
  validatePreinstalledFiles,
} from "@desktop/preinstalled-tools/archive.js";
import { rewritePreinstalledFiles } from "@desktop/preinstalled-tools/rewrite.js";
import { renamePreinstalledPath } from "@desktop/preinstalled-tools/rename.js";
import {
  PreinstalledToolFailure,
  checkPreinstalledToolSpace,
  classifyPreinstalledToolFailure,
  downloadPreinstalledTool,
} from "@desktop/preinstalled-tools/download.js";
import {
  guardedRemoveDirectories,
  removePreinstalledDirectory,
  assertPreinstalledDirectoriesIdle,
  PreinstalledToolsInUse,
} from "@desktop/preinstalled-tools/removal.js";
import {
  writePreinstalledEntries,
  removePreinstalledEntries,
  expandPreinstalledValue,
  preinstalledEntryExecutable,
  preinstalledEntryFiles,
} from "@desktop/preinstalled-tools/entries.js";

type Paths = ReturnType<typeof resolvePreinstalledToolPaths>;
const RUNTIME_CHECK_MAX_BUFFER = 1024 * 1024;

/**
 * Run one check; on timeout or cancel, end the whole process tree, settle only after stdio closes, and the caller cleans the check directory afterward.
 * Fix reason: execFile's timeout and cancel end only the direct child. After a POSIX entry execs into the target, descendants the target spawns
 * (e.g. Linux LibreOffice's soffice.bin) keep running after the check returns and the check directory is deleted.
 * POSIX now uses an independent process group and ends the whole group; Windows ends the shim, whose job object ends the target and its descendants.
 */
function runPreinstalledRuntimeCheck(
  file: string,
  args: string[],
  options: { cwd: string; signal: AbortSignal; timeoutMs: number },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    const outputBytes = { stdout: 0, stderr: 0 };
    let failure: { error: unknown } | undefined;
    const stop = (error: unknown) => {
      failure ??= { error };
      try {
        if (process.platform === "win32") child.kill();
        else if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // When the whole group has already exited, kill reports ESRCH and needs no handling.
      }
      // Descendants may still hold the pipe; close arrives only after proactively closing it.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(
      () => stop(new Error(`Run check timed out: ${options.timeoutMs}ms`)),
      options.timeoutMs,
    );
    const abort = () => stop(options.signal.reason);
    if (options.signal.aborted) abort();
    else options.signal.addEventListener("abort", abort, { once: true });
    for (const name of ["stdout", "stderr"] as const)
      child[name].on("data", (chunk: Buffer) => {
        outputBytes[name] += chunk.length;
        if (outputBytes[name] > RUNTIME_CHECK_MAX_BUFFER)
          stop(new Error(`Run check ${name} exceeded its limit`));
        else output[name].push(chunk);
      });
    child.once("error", stop);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", abort);
      const stdout = Buffer.concat(output.stdout).toString("utf8");
      const stderr = Buffer.concat(output.stderr).toString("utf8");
      if (failure) reject(failure.error);
      else if (code !== 0)
        reject(new Error(`Run check failed: ${file} exit code ${code ?? signal}\n${stderr}`));
      else resolve({ stdout, stderr });
    });
  });
}

/** One tool's sole operation owner; prepare's execution chance comes from the coordinator's serial queue. */
export class PreinstalledToolOwner {
  private state: Omit<PreinstalledToolState, "installed" | "agentEnabled">;
  // Keep only the entry definitions this process has seen, for revocation; entry content is still derived only from the current install record.
  private readonly knownEntries = new Map<string, PreinstalledToolEntry>();
  private record?: PreinstalledToolInstallation;
  private flight?: {
    id: string;
    controller: AbortController;
    promise: Promise<void>;
    publishing: boolean;
  };
  private deletion?: Promise<void>;
  private entryWrite?: Promise<void>;
  private disposed = false;
  private initialized = false;
  private storageLoaded = false;
  private initialization?: Promise<boolean>;
  constructor(
    private readonly options: {
      paths: Paths;
      toolId: string;
      displayName: string;
      manifest: PreinstalledToolManifest | null;
      appStartup: boolean;
      schedule(operation: () => Promise<void>, signal: AbortSignal): Promise<void>;
      createNetwork(): HostApiNetworkTransport;
      agentEnabled(): boolean;
      publish(): void;
      log: ReturnType<typeof createServiceLogger>;
      /** The absolute path of the Windows entry shim, resolved by Main; other platforms have none. */
      windowsEntryShim?: string;
    },
  ) {
    const { toolId, displayName, manifest } = options;
    for (const entry of manifest?.entries ?? []) this.knownEntries.set(entry.name, entry);
    this.state = {
      entryOutOfSync: false,
      toolId,
      displayName,
      status: "not-installed",
      target: manifest
        ? {
            resourceId: manifest.resourceId,
            version: manifest.version,
            archiveSizeBytes: manifest.archive.sizeBytes,
            installedSizeBytes: manifest.installedSizeBytes,
          }
        : null,
    };
  }
  snapshot(): PreinstalledToolState {
    return {
      ...this.state,
      agentEnabled: this.options.agentEnabled(),
      installed: this.record
        ? {
            resourceId: this.record.resourceId,
            version: this.record.version,
            installedSizeBytes: this.record.installedSizeBytes,
          }
        : null,
    };
  }
  ownsEntryFile(name: string): boolean {
    return [...this.knownEntries.keys()].some((entry) =>
      preinstalledEntryFiles(entry).includes(name),
    );
  }
  async syncEntries(): Promise<void> {
    await this.changeEntries(async () => {
      await this.reconcileEntries();
    });
  }
  /** Called only inside this tool's entry queue; delete withdraws the entry first, and all other calls align by the saved facts. */
  private async reconcileEntries(revoke = false): Promise<boolean> {
    const { paths, toolId, log } = this.options;
    // The old implementation updated the switch cache only after entry IO succeeded, and a failed publish would revive a closed entry; read the saved preference directly.
    const record = !revoke && this.options.agentEnabled() ? this.record : undefined;
    let direction = "remove";
    try {
      await removePreinstalledEntries(
        paths.binDir,
        [...this.knownEntries.values()].filter(
          (entry) => !record?.entries.some((current) => current.name === entry.name),
        ),
      );
      if (record) {
        direction = "write";
        await writePreinstalledEntries(paths.binDir, record, {
          windowsEntryShim: this.options.windowsEntryShim,
        });
      }
      this.update({ entryOutOfSync: false });
      return true;
    } catch (error) {
      this.update({ entryOutOfSync: true });
      log.warn(undefined, "The tool entries are not yet in sync with the saved facts", {
        toolId,
        direction,
        error: String(error),
      });
      return false;
    }
  }
  private async changeEntries(operation: () => Promise<void>): Promise<void> {
    // Downloads do not take this queue; entry operations of publish, delete and switch must be serial, preventing an old write from reviving a closed entry.
    const write = (this.entryWrite ?? Promise.resolve()).catch(() => undefined).then(operation);
    this.entryWrite = write;
    try {
      await write;
    } finally {
      if (this.entryWrite === write) this.entryWrite = undefined;
    }
  }
  canAutoPrepare(): boolean {
    return this.initialized && !!this.options.manifest && this.state.status !== "ready";
  }
  private update(patch: Partial<Omit<PreinstalledToolState, "installed" | "agentEnabled">>) {
    this.state = { ...this.state, ...patch };
    this.options.publish();
  }
  failInitialization(error: unknown): void {
    this.options.log.error(undefined, "Initialization failed, you can retry manually", {
      toolId: this.options.toolId,
      error: String(error),
    });
    this.update({ status: "failed", error: classifyPreinstalledToolFailure(error, "runtime") });
  }
  initialize(): Promise<boolean> {
    if (this.initialized) return Promise.resolve(true);
    if (this.initialization) return this.initialization;
    const task = this.initializeStorage()
      .then(
        () => {
          this.initialized = true;
          return true;
        },
        (error: unknown) => {
          this.failInitialization(error);
          return false;
        },
      )
      .finally(() => {
        if (this.initialization === task) this.initialization = undefined;
      });
    this.initialization = task;
    return task;
  }
  /** Read all tools' entry attribution first so the coordinator can safely clean ownerless files; this phase reclaims no versions. */
  async loadInstallation(): Promise<void> {
    if (this.storageLoaded) return;
    const { paths, toolId } = this.options;
    await mkdir(paths.stagingDir, { recursive: true });
    // staging never published a program; the old worker has exited, and leftover archives and temp files are cleaned directly.
    for (const name of await readdir(paths.stagingDir))
      await rm(join(paths.stagingDir, name), { recursive: true, force: true });
    await mkdir(paths.versionsDir, { recursive: true });
    this.record = undefined;
    try {
      const record = preinstalledToolInstallationSchema.parse(
        JSON.parse(await readFile(paths.recordPath, "utf8")),
      );
      if (
        record.toolId !== toolId ||
        record.platform !== process.platform ||
        record.arch !== process.arch ||
        resolve(record.installationDir) !== resolve(paths.versionsDir, record.resourceId)
      )
        throw new Error("The install record identity or directory does not match");
      for (const entry of record.entries) this.knownEntries.set(entry.name, entry);
      await validatePreinstalledFiles(record.installationDir, record);
      this.record = record;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        this.options.log.warn(undefined, "The install record did not pass the start-up check", {
          toolId,
          error: String(error),
        });
      await rm(paths.recordPath, { force: true });
    }
    this.storageLoaded = true;
  }
  private async initializeStorage(): Promise<void> {
    await this.loadInstallation();
    const { paths, manifest, toolId } = this.options;
    await this.changeEntries(async () => {
      // Deleting the shared bin wholesale would turn one tool's IO fault into every tool's prepare failing; withdraw by attribution first, keeping the version on failure.
      if (!(await this.reconcileEntries(true))) return;
      if (this.options.appStartup) {
        // The install record switches only after publish; the old version stays for this run and is reclaimed by occupancy at the next App start.
        for (const name of await readdir(paths.versionsDir)) {
          if (name === this.record?.resourceId) continue;
          try {
            await guardedRemoveDirectories([join(paths.versionsDir, name)]);
          } catch (error) {
            this.options.log.warn(undefined, "Kept an old version that is still in use or cannot be confirmed idle", {
              toolId,
              resourceId: name,
              error: String(error),
            });
          }
        }
      }
      await this.reconcileEntries();
    });
    this.update({
      status:
        this.record && (!manifest || this.record.resourceId === manifest.resourceId)
          ? "ready"
          : "not-installed",
      error: undefined,
    });
  }
  delete(): Promise<void> {
    if (this.deletion) return this.deletion;
    if (this.disposed) return Promise.resolve();
    const flight = this.flight?.promise;
    const { paths, log, toolId } = this.options;
    const task = Promise.resolve()
      .then(async () => {
        // Delete first acquires this tool's attribution, then waits for prepares already admitted; a new prepare must queue after the delete.
        await flight;
        if (!(await this.initialize())) return;
        await this.changeEntries(async () => {
          if (!this.record) return;
          this.update({ deletionBlocked: false });
          if (!(await this.reconcileEntries(true))) return;
          try {
            await assertPreinstalledDirectoriesIdle([paths.versionsDir]);
            await rm(paths.recordPath, { force: true });
            this.record = undefined;
            this.update({ status: "not-installed", deletionBlocked: false, error: undefined });
            await rm(paths.versionsDir, { recursive: true, force: true });
            await mkdir(paths.versionsDir, { recursive: true });
            log.info(undefined, "Tool resources deleted", { toolId });
          } catch (error) {
            if (this.record) {
              await this.reconcileEntries();
              if (error instanceof PreinstalledToolsInUse) this.update({ deletionBlocked: true });
            }
            log.warn(undefined, "Tool deletion did not finish", { toolId, error: String(error) });
            if (!(error instanceof PreinstalledToolsInUse)) throw error;
          }
        });
      })
      .finally(() => {
        if (this.deletion === task) this.deletion = undefined;
      });
    this.deletion = task;
    return task;
  }
  prepare(): Promise<void> {
    if (this.deletion) return this.deletion.then(() => this.prepare());
    if (!this.initialized && !this.disposed)
      return this.initialize().then((ready) => (ready ? this.prepare() : undefined));
    if (this.disposed || !this.options.manifest || this.state.status === "ready")
      return Promise.resolve();
    if (this.flight)
      return this.flight.controller.signal.aborted
        ? this.flight.promise.then(() => this.prepare())
        : this.flight.promise;
    const controller = new AbortController();
    const id = randomUUID();
    let outcome: Partial<PreinstalledToolState> = {
      status: "not-installed",
      phase: undefined,
      downloadedBytes: undefined,
      error: undefined,
    };
    const finish = () => {
      if (this.flight?.id !== id) return;
      // Attribution is released and pushed only after cleanup and queue removal end, so an immediate retry does not join an already-canceled old operation.
      this.flight = undefined;
      this.update(outcome);
    };
    const promise = Promise.resolve()
      .then(() =>
        this.options.schedule(async () => {
          outcome = await this.install(id, controller.signal);
        }, controller.signal),
      )
      .then(finish, (error: unknown) => {
        this.options.log.error(undefined, "Failed to finish the preparation", {
          toolId: this.options.toolId,
          operationId: id,
          error: String(error),
        });
        outcome = {
          status: "failed",
          phase: undefined,
          downloadedBytes: undefined,
          error: classifyPreinstalledToolFailure(error, "runtime"),
        };
        finish();
      });
    this.flight = { id, controller, promise, publishing: false };
    this.update({
      status: "preparing",
      phase: "queued",
      downloadedBytes: 0,
      error: undefined,
      deletionBlocked: false,
    });
    return promise;
  }
  async cancel(): Promise<void> {
    const flight = this.flight;
    if (!flight) return;
    if (!flight.publishing) flight.controller.abort();
    await flight.promise;
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await this.cancel();
    await this.deletion;
    await this.initialization;
    await this.entryWrite;
  }
  private async checkRuntime(
    record: PreinstalledToolInstallation,
    manifest: PreinstalledToolManifest,
    staging: string,
    signal: AbortSignal,
  ): Promise<void> {
    for (const check of manifest.runtimeChecks) {
      const directory = await mkdtemp(join(staging, "check-"));
      try {
        // The check entry lives only in a private temp directory; the public bin must not see the new version until the install record is published.
        await writePreinstalledEntries(directory, record, {
          checkTempDir: directory,
          windowsEntryShim: this.options.windowsEntryShim,
        });
        const args = check.args.map((value) =>
          expandPreinstalledValue(value, record.installationDir, directory),
        );
        const result = await runPreinstalledRuntimeCheck(
          join(directory, preinstalledEntryExecutable(check.entry)),
          args,
          { cwd: record.installationDir, signal, timeoutMs: check.timeoutMs },
        );
        if (!`${result.stdout}\n${result.stderr}`.includes(check.expectedOutput))
          throw new Error("The run check output does not match");
      } finally {
        await removePreinstalledDirectory(directory);
      }
    }
  }
  private async install(id: string, signal: AbortSignal): Promise<Partial<PreinstalledToolState>> {
    const { manifest, paths, log, toolId } = this.options;
    if (!manifest) return { status: "not-installed" };
    const staging = join(paths.stagingDir, id);
    const payload = join(staging, "payload");
    const archive = join(staging, "resource.tar.gz");
    const installationDir = join(paths.versionsDir, manifest.resourceId);
    let moved = false;
    let published = false;
    let outcome: Partial<PreinstalledToolState> = {
      status: "not-installed",
      phase: undefined,
      downloadedBytes: undefined,
      error: undefined,
    };
    let errorKind: PreinstalledToolError = "runtime";
    const phase = (value: NonNullable<PreinstalledToolState["phase"]>) => {
      signal.throwIfAborted();
      if (this.flight?.id !== id) throw new Error("The prepare operation is no longer valid");
      this.update({ status: "preparing", phase: value, error: undefined });
      log.info(undefined, "Prepare phase", {
        toolId,
        operationId: id,
        resourceId: manifest.resourceId,
        phase: value,
      });
    };
    const logRenameRetry = (detail: { code: string; attempt: number; waitedMs: number }) =>
      log.warn(undefined, "The rename is blocked, waiting to retry", {
        toolId,
        operationId: id,
        resourceId: manifest.resourceId,
        ...detail,
      });
    try {
      if (
        !manifest.platforms.some(
          (target) => target.platform === process.platform && target.arch === process.arch,
        )
      )
        throw new PreinstalledToolFailure("unsupported", "The target platform does not match");
      await mkdir(payload, { recursive: true });
      await checkPreinstalledToolSpace(paths.stagingDir, manifest);
      await downloadPreinstalledTool({
        manifest,
        archive,
        signal,
        createNetwork: this.options.createNetwork,
        progress: (downloadedBytes) => {
          if (this.flight?.id === id && !signal.aborted) this.update({ downloadedBytes });
        },
        phase,
        operationId: id,
        log,
      });
      errorKind = "extract";
      phase("extracting");
      await extractPreinstalledArchive(archive, payload, manifest, signal);
      errorKind = "checksum";
      await validatePreinstalledFiles(payload, manifest);
      signal.throwIfAborted();
      errorKind = "extract";
      await rewritePreinstalledFiles({
        directory: payload,
        installationDir,
        manifest,
        signal,
        log,
      });
      // Move to the final directory first, then run the check through the same entry, so install-path placeholders match post-publish exactly.
      errorKind = "runtime";
      await guardedRemoveDirectories([installationDir]);
      await renamePreinstalledPath(payload, installationDir, { signal, onRetry: logRenameRetry });
      moved = true;
      const record = preinstalledToolInstallationSchema.parse({
        schemaVersion: 1,
        toolId,
        resourceId: manifest.resourceId,
        version: manifest.version,
        platform: process.platform,
        arch: process.arch,
        installationDir,
        installedSizeBytes: manifest.installedSizeBytes,
        requiredFiles: manifest.requiredFiles,
        entries: manifest.entries,
        installedAt: new Date().toISOString(),
      });
      phase("checking");
      await this.checkRuntime(record, manifest, staging, signal);
      const temporaryRecord = join(staging, "installation.json");
      await writeFile(temporaryRecord, JSON.stringify(record));
      signal.throwIfAborted();
      // The final cancel check and commit admission have no await between them; an admitted atomic publish must settle first - a success record cannot be withdrawn.
      if (this.flight?.id !== id) throw new Error("The prepare operation is no longer valid");
      this.flight.publishing = true;
      // An admitted publish does not respond to cancel, and a retry passes no signal.
      await renamePreinstalledPath(temporaryRecord, paths.recordPath, { onRetry: logRenameRetry });
      published = true;
      for (const entry of record.entries) this.knownEntries.set(entry.name, entry);
      this.record = record;
      outcome = { status: "ready", phase: undefined, downloadedBytes: undefined, error: undefined };
      await this.syncEntries();
      log.info(undefined, "Install publish finished", {
        toolId,
        operationId: id,
        resourceId: manifest.resourceId,
      });
    } catch (error) {
      if (!published)
        outcome = {
          status: signal.aborted ? "not-installed" : "failed",
          phase: undefined,
          downloadedBytes: undefined,
          error: signal.aborted ? undefined : classifyPreinstalledToolFailure(error, errorKind),
        };
      log.warn(undefined, signal.aborted ? "Preparation canceled" : "Preparation failed", {
        toolId,
        operationId: id,
        resourceId: manifest.resourceId,
        // A run failure cannot imply simulation support; keep the resource and host architectures for export-log diagnosis.
        binaryArch: manifest.binaryArch,
        hostArch: process.arch,
        errorKind: classifyPreinstalledToolFailure(error, errorKind),
        error: String(error),
      });
    } finally {
      try {
        if (moved && !published) await guardedRemoveDirectories([installationDir]);
        await removePreinstalledDirectory(staging);
      } catch (error) {
        if (!published)
          outcome = {
            status: "failed",
            phase: undefined,
            downloadedBytes: undefined,
            // A cleanup error must not overwrite the install phase's confirmed cause; a new ENOSPC still takes precedence in the classifier.
            error: classifyPreinstalledToolFailure(error, outcome.error ?? "runtime"),
          };
        log.warn(undefined, "Failed to clean the prepare temporary folder", {
          toolId,
          operationId: id,
          error: String(error),
        });
      }
    }
    return outcome;
  }
}
