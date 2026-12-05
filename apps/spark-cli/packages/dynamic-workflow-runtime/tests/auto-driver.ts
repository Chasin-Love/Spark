/**
 * AutoDriver: an **autonomous** fake driver for integration tests - plays Boundary B’s driver port and the "model" at once.
 * In the engine-core fake-driver suite (pure package tests/engine) the test drives the report sink by hand; this package’s integration tests
 * need a driver that **automatically** answers by script when `startAsk` arrives (stats + submit/turn-end/fail),
 * because the sandbox child process runs in real time and the test cannot step in beat by beat.
 *
 * No timers / clock / session / disk: answers advance asynchronously via queueMicrotask (no synchronous re-entry on the engine call stack).
 * Same pattern as the pure package’s FakeDriver, the autonomous version; house rules forbid importing the test tree across packages - implemented independently here.
 */

import type {
  ActorRef,
  ArtifactPublishRequest,
  ArtifactVersionRecord,
  AskMessage,
  AskStats,
  InstanceRef,
  JournalStorePort,
  PersonaSpec,
  RunEvent,
  SessionRef,
  SubmitVerdict,
  WorkflowDriver,
  WorkflowError,
  WorkflowReportSink,
  WorldReadOp,
} from "@spark/dynamic-workflow";
import { refToString } from "@spark/dynamic-workflow";

/** One step the driver takes on the model’s behalf after a single ask dispatch.*/
export type AskAction =
  /**
   * `delayMs`: this step runs not on a microtask but after a real timer. For tests where "who settles first" is load-bearing: two
   * request lines may land in two stdout chunks of the child process and be admitted by the parent on two ticks, at which point the "one more
   * round trip settles later" microtask-count argument no longer holds, and only a real time difference pins the order (resume.test.ts).
   */
  | { type: "submit"; payload: unknown; stats?: AskStats; delayMs?: number }
  | { type: "text"; finalText: string; stats?: AskStats }
  | { type: "fail"; error: WorkflowError }
  /** Deterministic model-side error: the driver settles no node and stops the whole run via `stopRun` (ProviderStop).*/
  | { type: "stop-run"; error: WorkflowError };

/** The responder for one ask site: gives one step or a sequence of steps from the instance/messages (a sequence scripts a repair/nudge series).*/
export type AskResponder = (ctx: { instance: InstanceRef; message: AskMessage }) => AskAction | AskAction[];

export interface AutoDriverConfig {
  /** Ask responders keyed by site id. A typed ask must be given (otherwise it submits `{}` by default, which mostly fails validation).*/
  asks?: Record<string, AskResponder>;
  /** world-read handler (args is the positional argument array); returns [] for glob and "" for read by default.*/
  worldReads?: (op: WorldReadOp, args: unknown[]) => unknown | Promise<unknown>;
  /**
   * Publish handler for content artifacts (user-facing artifacts, docs/dynamic-workflow/authoring.md). By default it echoes back a record per request -
   * a real driver reads bytes and writes the store here; the integration test only cares whether the request shape and the record make it back
   * into the journal verbatim. A throw/rejection simulates the node-level rejection of the `ArtifactSourceMissing` family.
   */
  artifacts?: (request: ArtifactPublishRequest) => ArtifactVersionRecord | Promise<ArtifactVersionRecord>;
  /** startAsk hook (the resume tests use it to assert "zero dispatch" or to fail on purpose).*/
  onStartAsk?: (instance: InstanceRef, message: AskMessage) => void;
}

interface StartAskCall {
  session: SessionRef;
  instance: InstanceRef;
  message: AskMessage;
}

export class AutoDriver implements WorkflowDriver {
  readonly events: RunEvent[] = [];
  readonly startAsks: StartAskCall[] = [];
  readonly sessionCreations: ActorRef[] = [];
  readonly cancels: InstanceRef[] = [];
  /** Every request received for a content-artifact publish (asserts the wire protocol and the engine pass-through).*/
  readonly artifactPublishes: ArtifactPublishRequest[] = [];

  private sink: WorkflowReportSink | undefined;
  private readonly scripts = new Map<string, { actions: AskAction[]; idx: number }>();

  constructor(
    readonly journal: JournalStorePort,
    private readonly config: AutoDriverConfig = {},
  ) {}

  /** The harness back-fills the sink after constructing the engine (breaks the driver<->engine dependency cycle).*/
  attach(sink: WorkflowReportSink): void {
    this.sink = sink;
  }

  createActorSession(actor: ActorRef, _persona: PersonaSpec): Promise<SessionRef> {
    this.sessionCreations.push(actor);
    return Promise.resolve({ id: `session:${refToString(actor)}` });
  }

  startAsk(session: SessionRef, instance: InstanceRef, message: AskMessage): void {
    this.startAsks.push({ session, instance, message });
    this.config.onStartAsk?.(instance, message);
    const responder = this.config.asks?.[instance.siteId];
    const raw = responder ? responder({ instance, message }) : defaultAction(message);
    const actions = Array.isArray(raw) ? raw : [raw];
    this.scripts.set(refToString(instance), { actions, idx: 0 });
    this.perform(instance);
  }

  respondToSubmit(instance: InstanceRef, verdict: SubmitVerdict): void {
    if (verdict.kind === "accept") return;
    // reject / nudge -> advance to the next scripted step (scripted repair/nudge sequence).
    const script = this.scripts.get(refToString(instance));
    if (script === undefined) return;
    script.idx++;
    this.perform(instance);
  }

  cancelAsk(instance: InstanceRef): void {
    this.cancels.push(instance);
  }

  executeWorldRead(op: WorldReadOp, args: unknown[]): Promise<unknown> {
    const handler = this.config.worldReads ?? defaultWorldRead;
    return Promise.resolve(handler(op, args));
  }

  // async instead of `Promise.resolve(handler(...))`: when the handler throws synchronously, the latter lets the exception escape
  // executeArtifactPublish **synchronously**, landing in the harness readline callback as an uncaught
  // exception, and the run hangs forever. async turns a synchronous throw into a rejection - a real driver is an async method, so this matches.
  async executeArtifactPublish(request: ArtifactPublishRequest): Promise<ArtifactVersionRecord> {
    this.artifactPublishes.push(request);
    const handler = this.config.artifacts ?? defaultArtifactPublish;
    return handler(request);
  }

  emit(event: RunEvent): void {
    this.events.push(event);
  }

  private perform(instance: InstanceRef): void {
    const script = this.scripts.get(refToString(instance));
    if (script === undefined) return;
    const action = script.actions[script.idx];
    if (action === undefined) return; // No more steps: the engine exhausts repair/nudge and settles the failure itself.
    const delayMs = action.type === "submit" ? action.delayMs : undefined;
    const schedule = (fn: () => void): void => {
      if (delayMs === undefined) queueMicrotask(fn);
      else setTimeout(fn, delayMs);
    };
    schedule(() => {
      const sink = this.sink;
      if (sink === undefined) throw new Error("AutoDriver: sink 未 attach");
      if (action.type !== "fail" && action.type !== "stop-run" && action.stats !== undefined)
        sink.askStats(instance, action.stats);
      switch (action.type) {
        case "submit":
          sink.askSubmitAttempted(instance, action.payload);
          return;
        case "text":
          sink.askTurnEnded(instance, action.finalText);
          return;
        case "fail":
          sink.askFailed(instance, action.error);
          return;
        case "stop-run":
          sink.stopRun(action.error);
          return;
      }
    });
  }

  // ------------------------------- assertion helpers -------------------------------

  startAskCount(): number {
    return this.startAsks.length;
  }

  eventsOfType<T extends RunEvent["type"]>(type: T): Array<Extract<RunEvent, { type: T }>> {
    return this.events.filter((e) => e.type === type) as Array<Extract<RunEvent, { type: T }>>;
  }
}

/** Fallback when no responder is set: an untyped ask gets a final text reply; a typed ask submits `{}` (mostly fails validation, fallback only).*/
function defaultAction(message: AskMessage): AskAction {
  return message.typed ? { type: "submit", payload: {} } : { type: "text", finalText: "ok" };
}

/** Default artifact publish: echoes one record per request (the bytes live in the store, the test does not care about them).*/
function defaultArtifactPublish(request: ArtifactPublishRequest): ArtifactVersionRecord {
  return {
    id: request.id,
    kind: request.op,
    version: request.version,
    contentType: request.op === "markdown" ? "text/markdown" : "application/octet-stream",
    bytes: (request.content ?? request.path ?? "").length,
    uri: `zcode-artifact://auto/${request.id}/${request.version}`,
    ...(request.path === undefined ? {} : { sourcePath: request.path }),
    publishedAt: 1,
  };
}

/** Default world-read: glob -> [], read -> "".*/
function defaultWorldRead(op: WorldReadOp): unknown {
  return op === "glob" ? [] : "";
}
