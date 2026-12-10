import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  PreinstalledToolConfiguration,
  PreinstalledToolsRelease,
  PreinstalledToolsState,
} from "@spark/shared/preinstalled-tools";
import {
  resolvePreinstalledToolPaths,
  resolvePreinstalledToolsPaths,
} from "@spark/shared/preinstalled-tools/node";
import type { createServiceLogger, HostApiNetworkTransport } from "@spark/services/node";
import { PreinstalledToolOwner } from "@desktop/preinstalled-tools/installation.js";
import { removePreinstalledEntryFile } from "@desktop/preinstalled-tools/entries.js";
import { guardedRemoveDirectories } from "@desktop/preinstalled-tools/removal.js";

type QueuedPreparation = {
  operation(): Promise<void>;
  signal: AbortSignal;
  resolve(): void;
  reject(error: unknown): void;
  cancel(): void;
};

/** The sole coordinator within the release identity: it owns only global settings and the serial execution queue; tool facts still belong to their owners. */
export class PreinstalledToolsCoordinator {
  private readonly owners: Map<string, PreinstalledToolOwner>;
  private readonly queue: QueuedPreparation[] = [];
  private pump?: Promise<void>;
  private autoInstallEnabled = false;
  private agentDisabled = new Set<string>();
  private initialization?: Promise<boolean>;
  private initialized = false;
  private disposed = false;
  private preferenceWrite?: Promise<void>;
  constructor(
    private readonly options: {
      dataRoot: string;
      release: PreinstalledToolsRelease;
      /** null means the manifest is unavailable: no owner, and no entry or directory is reclaimed by catalog attribution. */
      tools: PreinstalledToolConfiguration[] | null;
      appStartup: boolean;
      readAutoInstall(): Promise<boolean>;
      persistAutoInstall(enabled: boolean): Promise<void>;
      readAgentDisabled(): Promise<string[]>;
      persistAgentDisabled(toolIds: string[]): Promise<void>;
      createNetwork(): HostApiNetworkTransport;
      publish(state: PreinstalledToolsState): void;
      log: ReturnType<typeof createServiceLogger>;
      windowsEntryShim?: string;
    },
  ) {
    this.owners = new Map(
      (options.tools ?? []).map((tool) => [
        tool.toolId,
        new PreinstalledToolOwner({
          ...tool,
          appStartup: options.appStartup,
          paths: resolvePreinstalledToolPaths({ ...options, toolId: tool.toolId }),
          createNetwork: options.createNetwork,
          windowsEntryShim: options.windowsEntryShim,
          agentEnabled: () => !this.agentDisabled.has(tool.toolId),
          log: options.log,
          publish: () => this.publish(),
          schedule: (operation, signal) => this.schedule(operation, signal),
        }),
      ]),
    );
  }
  snapshot(): PreinstalledToolsState {
    return {
      autoInstallEnabled: this.autoInstallEnabled,
      tools: [...this.owners.values()].map((owner) => owner.snapshot()),
    };
  }
  private publish() {
    this.options.publish(this.snapshot());
  }
  initialize(): Promise<boolean> {
    if (this.initialized) return Promise.resolve(true);
    if (this.initialization) return this.initialization;
    const task = Promise.resolve()
      .then(async () => {
        this.autoInstallEnabled = await this.options.readAutoInstall();
        this.agentDisabled = new Set(await this.options.readAgentDisabled());
        const paths = resolvePreinstalledToolsPaths(this.options);
        await mkdir(paths.rootDir, { recursive: true });
        await mkdir(paths.binDir, { recursive: true });
        await mkdir(paths.toolsDir, { recursive: true });
        const loadedOwners: PreinstalledToolOwner[] = [];
        for (const owner of this.owners.values()) {
          try {
            await owner.loadInstallation();
            loadedOwners.push(owner);
          } catch (error) {
            owner.failInitialization(error);
          }
        }
        // Fix reason: an unavailable manifest used to come in as an empty list, every entry was revoked as ownerless, and every tool directory was treated as
        // moved out of catalog and deleted. With attribution unknown, both are skipped: entries stay as last derived from install records,
        // left for a manifest-available startup to align.
        const catalogAvailable = this.options.tools !== null;
        // Known tools' own align functions report IO failures; only ownerless files are cleaned, and a directory they may point to must not be reclaimed before cleanup fails.
        for (const name of catalogAvailable ? await readdir(paths.binDir) : []) {
          if ([...this.owners.values()].some((owner) => owner.ownsEntryFile(name))) continue;
          // An ownerless .exe on Windows may still be running, so rename-move it away first; .retired gets only best-effort cleanup.
          await removePreinstalledEntryFile(paths.binDir, name);
        }
        for (const owner of loadedOwners) await owner.initialize();
        if (this.options.appStartup && catalogAvailable) {
          // The ownerless entry is revoked, and tools moved out of catalog no longer expose an entry; a busy directory waits for a later startup.
          for (const entry of await readdir(paths.toolsDir, { withFileTypes: true })) {
            if (!entry.isDirectory() || this.owners.has(entry.name)) continue;
            try {
              await guardedRemoveDirectories([join(paths.toolsDir, entry.name)]);
            } catch (error) {
              this.options.log.warn(undefined, "Kept a removed tool that is still in use", {
                toolId: entry.name,
                error: String(error),
              });
            }
          }
        }
        this.initialized = true;
        this.publish();
        return true;
      })
      .catch((error: unknown) => {
        for (const owner of this.owners.values()) owner.failInitialization(error);
        return false;
      })
      .finally(() => {
        if (this.initialization === task) this.initialization = undefined;
      });
    this.initialization = task;
    return task;
  }
  private owner(toolId: string): PreinstalledToolOwner {
    const owner = this.owners.get(toolId);
    if (!owner) throw new Error(`Unknown preinstalled tool: ${toolId}`);
    return owner;
  }
  async prepare(toolId: string): Promise<void> {
    const owner = this.owner(toolId);
    if (!this.disposed && (await this.initialize())) await owner.prepare();
  }
  prepareAll(): void {
    if (this.disposed) return;
    for (const owner of this.owners.values())
      if (owner.canAutoPrepare())
        void owner
          .prepare()
          .catch((error) => this.options.log.error(undefined, "Failed to finish the preparation", String(error)));
  }
  async cancel(toolId: string): Promise<void> {
    await this.owner(toolId).cancel();
  }
  async delete(toolId: string): Promise<void> {
    if (await this.initialize()) await this.owner(toolId).delete();
  }
  async setAutoInstallEnabled(enabled: boolean): Promise<void> {
    await this.writePreference(async () => {
      await this.options.persistAutoInstall(enabled);
      this.autoInstallEnabled = enabled;
      this.publish();
      if (enabled) this.prepareAll();
    });
  }
  async setAgentEnabled(toolId: string, enabled: boolean): Promise<void> {
    const owner = this.owner(toolId);
    if (!(await this.initialize())) throw new Error("Preinstalled tools settings are not initialized yet");
    await this.writePreference(async () => {
      const disabled = new Set(this.agentDisabled);
      if (enabled) disabled.delete(toolId);
      else disabled.add(toolId);
      // Save the sole preference fact first; a write failure must not revoke entries or push a new switch value.
      await this.options.persistAgentDisabled([...disabled]);
      this.agentDisabled = disabled;
      await owner.syncEntries();
    });
  }
  async syncEntries(toolId: string): Promise<void> {
    const owner = this.owner(toolId);
    if (await this.initialize()) await owner.syncEntries();
  }
  private async writePreference(operation: () => Promise<void>): Promise<void> {
    if (this.disposed) throw new Error("The preinstalled tools process is exiting");
    const write = (this.preferenceWrite ?? Promise.resolve())
      .catch(() => undefined)
      .then(operation);
    this.preferenceWrite = write;
    try {
      await write;
    } finally {
      if (this.preferenceWrite === write) this.preferenceWrite = undefined;
    }
  }
  private schedule(operation: () => Promise<void>, signal: AbortSignal): Promise<void> {
    if (this.disposed || signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const job: QueuedPreparation = {
        operation,
        signal,
        resolve,
        reject,
        cancel: () => {
          const index = this.queue.indexOf(job);
          if (index < 0) return;
          this.queue.splice(index, 1);
          signal.removeEventListener("abort", job.cancel);
          resolve();
        },
      };
      this.queue.push(job);
      signal.addEventListener("abort", job.cancel, { once: true });
      this.startPump();
    });
  }
  private startPump(): void {
    if (this.pump || this.disposed) return;
    const flight = Promise.resolve()
      .then(async () => {
        while (this.queue.length && !this.disposed) {
          const job = this.queue.shift()!;
          job.signal.removeEventListener("abort", job.cancel);
          try {
            if (!job.signal.aborted) await job.operation();
            job.resolve();
          } catch (error) {
            job.reject(error);
          }
        }
      })
      .finally(() => {
        if (this.pump === flight) this.pump = undefined;
        // An owner's completion callback can enqueue a new request; an old pump's winding down must not be mistaken for an empty queue.
        if (this.queue.length) this.startPump();
      });
    this.pump = flight;
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.owners.values()].map((owner) => owner.dispose()));
    await this.pump;
    await this.preferenceWrite;
    await this.initialization;
  }
}
