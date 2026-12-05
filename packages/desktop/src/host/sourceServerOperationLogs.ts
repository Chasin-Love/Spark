import { Emitter } from "@spark/rpc";
import {
  getRemoteTransferProgressKey,
  normalizeRemoteConnectionError,
  remoteConnectionFailureLogLevel,
  sanitizeRemoteConnectionLog,
  sourceServerOperationLogSchema,
  type ConnectionProfile,
  type RemoteTarget,
  type SourceServerOperationLog,
} from "@spark/shared";
import type { TransportContext } from "@spark/server/source-server";

type Operation = { sequence: number; logs: SourceServerOperationLog[] };

/** Start and success copy for each device operation kind; failure copy comes from the normalized error. */
const OPERATION_MESSAGES: Record<
  SourceServerOperationLog["operation"],
  { phase: string; start: string; ready: string }
> = {
  connect: {
    phase: "probe",
    start: "Checking the remote device",
    ready: "Remote connection ready",
  },
  update: {
    phase: "probe",
    start: "Checking the remote device",
    ready: "Source Server update completed",
  },
  stop: { phase: "stop", start: "Stopping the remote service", ready: "Remote service stopped" },
  // Coupling point: the phase name is also the fallback phase key for error normalization. `restart` is already taken by install progress (the CLI
  // `source-server-install-progress` phase meaning restarting the daemon after an update install): `connectionErrors.ts`
  // phaseCodes falls it back to `remote-install-failed`, and the update progress UI also shows "restarting" by it. Restarting the remote service
  // with `restart` reused would misreport unrecognized failures as install failures, so the independent phase name `service-restart` is used.
  // Before renaming or adding a phase, cross-check phaseCodes and SourceServerUpdateActivity's phase mapping.
  restart: {
    phase: "service-restart",
    start: "Restarting the remote service",
    ready: "Remote service restarted and reconnected",
  },
};

/** The only log history inside the Host; shared by connect/update/stop/restart, and the Renderer's subscription serves only as a query-invalidation notification. */
export class SourceServerOperationLogs {
  private sequence = 0;
  private readonly profileKeys = new Map<string, string>();
  private readonly operations = new Map<string, Operation>();
  private readonly emitter = new Emitter<SourceServerOperationLog>();
  readonly onDidAppend = this.emitter.event;

  constructor(private readonly now: () => number) {}

  read(
    profile: Pick<ConnectionProfile, "profileId" | "sourceServerId">,
  ): SourceServerOperationLog[] {
    const key = profile.sourceServerId
      ? `source:${profile.sourceServerId}`
      : this.profileKeys.get(profile.profileId);
    const operation = key ? this.operations.get(key) : undefined;
    return operation?.logs.map((entry) => ({ ...entry })) ?? [];
  }

  removeProfile(profileId: string): void {
    const key = this.profileKeys.get(profileId);
    this.profileKeys.delete(profileId);
    if (key && ![...this.profileKeys.values()].includes(key)) this.operations.delete(key);
  }

  async run<T extends { sourceServerId: string; profileId: string }>(
    operation: SourceServerOperationLog["operation"],
    profile: ConnectionProfile,
    target: RemoteTarget,
    context: TransportContext | undefined,
    task: (context: TransportContext) => Promise<T>,
  ): Promise<T> {
    const current: Operation = { sequence: ++this.sequence, logs: [] };
    let key = profile.sourceServerId
      ? `source:${profile.sourceServerId}`
      : `profile:${profile.profileId}`;
    let ownerProfileId = profile.profileId;
    const previous = this.operations.get(key);
    this.profileKeys.set(ownerProfileId, key);
    this.operations.set(key, current);
    const secrets =
      target.kind === "ssh"
        ? [target.password, target.privateKeyPassphrase, target.privateKeyPath].filter(
            (value): value is string => typeof value === "string",
          )
        : [];
    const messages = OPERATION_MESSAGES[operation];
    let phase = messages.phase;
    let active = true;
    const emit = (
      event: { phase: string; message: string; progress?: number },
      level: SourceServerOperationLog["level"] = "info",
    ) => {
      if (!active || this.operations.get(key) !== current) return;
      phase = event.phase;
      const message = sanitizeRemoteConnectionLog(event.message, secrets);
      if (!message) return;
      const entry = sourceServerOperationLogSchema.parse({
        ...event,
        message,
        level,
        profileId: ownerProfileId,
        operation,
        timestamp: this.now(),
      });
      if (entry.progress !== undefined) {
        current.logs = current.logs.filter(
          (previous) => previous.phase !== entry.phase || previous.progress === undefined,
        );
      }
      // Why: remote download progress is plain-text lines printed once per second by the wget/curl bypass script without a progress field, so the rule above could not merge them,
      // and samples were appended one by one: the device log flooded, and a slow-network download over about 100 seconds pushed the same operation's start, precheck, and warnings out of the window.
      // Text progress now keeps only the newest line per transfer key when written into this single history; the UI shows the query result directly with no second merge.
      const transferKey = getRemoteTransferProgressKey(entry.message);
      if (transferKey) {
        current.logs = current.logs.filter(
          (previous) => getRemoteTransferProgressKey(previous.message) !== transferKey,
        );
      }
      current.logs = [...current.logs, entry].slice(-100);
      this.emitter.fire(entry);
      context?.onLog?.({ ...event, message, level });
    };
    emit({ phase, message: messages.start });
    try {
      // The previous default of info overrode the environment probe's warn, so risk hints lost their warning style; the producer level is kept.
      const result = await task({ ...context, onLog: (event) => emit(event, event.level) });
      const nextKey = `source:${result.sourceServerId}`;
      if (nextKey !== key && this.operations.get(key) === current) {
        // An identity generation change creates a new Source/Profile; the old device keeps only its own pre-change history.
        if (profile.sourceServerId && previous) this.operations.set(key, previous);
        else this.operations.delete(key);
      }
      key = nextKey;
      ownerProfileId = result.profileId;
      this.profileKeys.set(ownerProfileId, key);
      const latest = this.operations.get(key);
      if (!latest || latest.sequence <= current.sequence) this.operations.set(key, current);
      emit({ phase: "ready", message: messages.ready, progress: 1 });
      return result;
    } catch (error) {
      const failure = normalizeRemoteConnectionError(error, phase);
      emit({ phase, message: failure.message }, remoteConnectionFailureLogLevel(failure.code));
      // Keep the instanceof semantics of the existing domain Error while giving RPC a recognizable code and a non-empty message.
      throw Object.assign(error instanceof Error ? error : new Error(failure.message), {
        ...failure,
        message:
          sanitizeRemoteConnectionLog(failure.message, secrets) || "Remote connection failed",
      });
    } finally {
      active = false;
    }
  }

  dispose(): void {
    this.profileKeys.clear();
    this.operations.clear();
    this.emitter.dispose();
  }
}
