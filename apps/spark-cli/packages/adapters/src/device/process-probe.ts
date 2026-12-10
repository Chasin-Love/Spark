import { readdir, readFile } from "node:fs/promises";
import { readDarwinProcessGroup, readDarwinProcessTable } from "./process-probe-darwin.js";
import {
  sampleLinuxProcessGroup,
  sampleLinuxProcessTrees,
  type LinuxProcReaders,
} from "./process-probe-linux.js";
import {
  defaultProbeExecFile,
  groupProcessTrees,
  isSamplablePid,
  toSample,
  PROCESS_PROBE_SAMPLE_TIMEOUT_MS,
  type ProcessProbeExecFile,
  type ProcessProbeSample,
} from "./process-probe-shared.js";
import { readWindowsProcessMemory } from "./process-probe-windows.js";

export {
  PROCESS_PROBE_SAMPLE_TIMEOUT_MS,
  type ProcessProbeCommandResult,
  type ProcessProbeExecFile,
  type ProcessProbeSample,
} from "./process-probe-shared.js";

/** The actual process-tree sampling scope: Windows tasklist has no ppid, so only directly connected processes are available.*/
export type ProcessTreeScope = "direct_process" | "process_tree";

/**
 * The generic process probe: given a batch of pids or one process group id, returns each process's RSS and cumulative CPU time.
 * MCP 5-minute sampling and Bash slow-command sampling share this module.
 *
 * Performance red lines constrain this module:
 * - the external-process whitelist is only macOS \`ps\` and Windows \`tasklist\`, at most one call per sampling;
 * - Linux always reads \`/proc\`, starting no process;
 * - each sampling has a 1-second timeout; a timeout or failure is always treated as "no sample this time", with no retry and no queueing;
 * - after 3 consecutive failures this instance disables itself until the caller explicitly \`reset()\`s it at the next reporting window.
 *
 * The failure budget belongs to the probe instance: in one CLI process each sampling scenario (MCP, Bash command) holds one long-lived instance,
 * scenarios never affect each other, and the caller \`reset()\`s them at window switches.
 */
export interface ProcessProbe {
  /**
   * Samples the whole process tree by root pid (including the root), returning root pid -> per-process samples.
   * A root that no longer exists at sampling time does not appear in the result; \`undefined\` means no sample this time.
   */
  sampleProcessTrees(
    rootPids: readonly number[],
  ): Promise<ReadonlyMap<number, readonly ProcessProbeSample[]> | undefined>;
  /** Samples by process group id; Windows has no process-group semantics, so it is always no-sample and starts no process.*/
  sampleProcessGroup(processGroupId: number): Promise<readonly ProcessProbeSample[] | undefined>;
  /** Zeroes the consecutive failure count at reporting-window switches, so a disabled probe becomes available again in the new window.*/
  reset(): void;
  /** This platform's \`sampleProcessTrees\` scope; callers label the sample range from it instead of judging the platform themselves.*/
  readonly treeScope: ProcessTreeScope;
}

export interface CreateProcessProbeOptions {
  execFile?: ProcessProbeExecFile;
  /** Lists the entries under \`/proc\`; Linux only*/
  listProcDirectory?: () => Promise<readonly string[]>;
  /** The reason for each sampling failure (including timeout); handed to the caller's own debug log, the probe itself does no I/O*/
  onSampleFailed?: (reason: string) => void;
  platform?: NodeJS.Platform;
  /** Reads \`/proc/<pid>/stat\` and \`/proc/<pid>/status\`; Linux only*/
  readProcFile?: (path: string) => Promise<string>;
}

export const PROCESS_PROBE_MAX_CONSECUTIVE_FAILURES = 3;

const PROBE_TIMED_OUT = Symbol("process-probe-timed-out");

export function createProcessProbe(options: CreateProcessProbeOptions = {}): ProcessProbe {
  const platform = options.platform ?? process.platform;
  const execFile = options.execFile ?? defaultProbeExecFile;
  const listProcDirectory = options.listProcDirectory ?? (() => readdir("/proc"));
  const readProcFile = options.readProcFile ?? ((path: string) => readFile(path, "utf8"));
  let consecutiveFailures = 0;

  const reportFailure = (reason: string): undefined => {
    consecutiveFailures += 1;
    try {
      options.onSampleFailed?.(reason);
    } catch {
      // An observation callback throwing must not affect sampling or business in return.
    }
    return undefined;
  };

  /** The single convergence point for one sampling: timeout, exception, and command failure all surface as "no sample" and accrue the failure budget.*/
  const sampleWithinBudget = async <T>(
    collect: (readers: LinuxProcReaders) => Promise<T>,
  ): Promise<T | undefined> => {
    if (consecutiveFailures >= PROCESS_PROBE_MAX_CONSECUTIVE_FAILURES) return undefined;
    const deadline = Date.now() + PROCESS_PROBE_SAMPLE_TIMEOUT_MS;
    let outcome: T | typeof PROBE_TIMED_OUT;
    try {
      outcome = await raceProbeTimeout(
        collect({
          isExpired: () => Date.now() >= deadline,
          listProcDirectory,
          readProcFile,
        }),
      );
    } catch (error) {
      return reportFailure(error instanceof Error ? error.message : String(error));
    }
    if (outcome === PROBE_TIMED_OUT) {
      return reportFailure(`采样超过 ${PROCESS_PROBE_SAMPLE_TIMEOUT_MS} 毫秒`);
    }
    consecutiveFailures = 0;
    return outcome;
  };

  return {
    treeScope: platform === "win32" ? "direct_process" : "process_tree",
    async sampleProcessTrees(rootPids) {
      const roots = [...new Set(rootPids.filter(isSamplablePid))];
      if (roots.length === 0) return new Map();
      if (platform === "win32") {
        const samples = await sampleWithinBudget(() => readWindowsProcessMemory(execFile, roots));
        if (!samples) return undefined;
        // tasklist has no ppid, so Windows "process tree" can only degrade to the root process itself; see treeScope.
        return new Map(samples.map((sample) => [sample.pid, [sample]]));
      }
      return await sampleWithinBudget(async (readers) =>
        platform === "linux"
          ? await sampleLinuxProcessTrees(readers, roots)
          : groupProcessTrees(await readDarwinProcessTable(execFile), roots),
      );
    },
    async sampleProcessGroup(processGroupId) {
      if (!isSamplablePid(processGroupId)) return undefined;
      // Windows has neither process-group semantics nor a zero-cost process-tree data source, so this sampling is given up directly.
      if (platform === "win32") return undefined;
      return await sampleWithinBudget(async (readers) =>
        platform === "linux"
          ? await sampleLinuxProcessGroup(readers, processGroupId)
          : (await readDarwinProcessGroup(execFile, processGroupId)).map(toSample),
      );
    },
    reset() {
      consecutiveFailures = 0;
    },
  };
}

/**
 * 1-second hard timeout: \`ps\` / \`tasklist\` are truly killed by execFile's timeout;
 * \`/proc\` reads cannot be cancelled and are aborted by readers.isExpired at batch boundaries; here it only judges failure and returns.
 */
async function raceProbeTimeout<T>(work: Promise<T>): Promise<T | typeof PROBE_TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<typeof PROBE_TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(PROBE_TIMED_OUT), PROCESS_PROBE_SAMPLE_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
