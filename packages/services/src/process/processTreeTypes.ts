import type { TraceId } from "@spark/shared";

export interface ProcessTreeTerminatorLogger {
  debug?: (traceId: TraceId | undefined, ...args: unknown[]) => void;
  warn: (traceId: TraceId | undefined, ...args: unknown[]) => void;
}

export interface WindowsTaskkillRequest {
  force: boolean;
  pid: number;
  timeoutMs: number;
}

export interface WindowsTaskkillResult {
  error?: unknown;
  stderr?: string;
}

export type WindowsTaskkillRunner = (
  request: WindowsTaskkillRequest,
) => Promise<WindowsTaskkillResult>;

export interface ProcessTreeTerminatorOptions {
  traceId?: TraceId;
  log?: ProcessTreeTerminatorLogger;
  forceAfterMs?: number;
  keepForceTimerRef?: boolean;
  /** The independent process group the POSIX Host owns at spawn(detached=true); used only for the cleanup boundary. */
  ownedProcessGroupId?: number;
  /** The time the Windows Host initiated the spawn; together with the exit time it bounds descendant ownership after the root exits. */
  ownedProcessStartedAtMs?: number;
  /** The time the Windows root was observed to exit; claiming new descendants created afterwards by a reused PID is forbidden. */
  ownedProcessExitedAtMs?: number;
  /** When the async query completes, reads the real exit event time of the managed ChildProcess. */
  resolveOwnedProcessExitedAtMs?: () => number | undefined;
  /** Windows taskkill dependency injection; production still defaults to async execFile, and deterministic timing tests can replace it. */
  windowsTaskkillRunner?: WindowsTaskkillRunner;
  /** Per-command budget for Windows taskkill; default 2 seconds, tests can shorten it. */
  windowsTaskkillTimeoutMs?: number;
  /** Absolute deadline of the whole Windows cleanup chain (Unix epoch ms); covers snapshot, EOF, taskkill and exit observation. */
  windowsCleanupDeadlineAtMs?: number;
}

export interface ProcessIdentity {
  parentPid: number;
  pid: number;
  processGroupId?: number;
  startTime: string;
}

export interface ProcessTreeOwnershipResolution {
  childStillOwned: boolean;
  currentIdentities: ProcessIdentity[];
  knownIdentities: ProcessIdentity[];
}

export interface ProcessTreeTerminationResult {
  remainingPids: number[];
}

export interface ProcessTreeSnapshot {
  rootPid: number;
  descendantPids: readonly number[];
  identities: readonly ProcessIdentity[];
  /** When the Windows process table query fails, empty identities do not mean the process tree has already exited. */
  identityVerification?: "verified" | "unavailable";
}

export interface ProcessTreeTerminatorWaitOptions extends ProcessTreeTerminatorOptions {
  snapshot?: ProcessTreeSnapshot;
  waitAfterForceMs?: number;
}
