/**
 * fake driver: drives the engine core with scripted verdicts + manually settled promises, no timer / clock / session / disk.
 * The test plays both "sandbox" (calling the engine host API) and "model" (calling the engine WorkflowReportSink).
 */

import type {
  ActorSessionSeed,
  ArtifactPublishRequest,
  ArtifactVersionRecord,
  AskMessage,
  InstanceRef,
  JournalStorePort,
  PersonaSpec,
  RunEvent,
  SessionRef,
  SubmitVerdict,
  WorkflowDriver,
  ActorRef,
  WorldReadOp,
} from "../../src/engine/index.js";
import { refToString } from "../../src/engine/index.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drains the microtask queue so the engine internal async dispatches (lazy session creation) advance into place. */
export async function flush(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

interface StartAskCall {
  session: SessionRef;
  instance: InstanceRef;
  message: AskMessage;
}

interface WorldReadCall {
  op: WorldReadOp;
  /** The positional-argument array (the script arguments Boundary A passes through untouched). */
  args: unknown[];
  deferred: Deferred<unknown>;
}

export interface FakeDriverOptions {
  /**
   * When true, **does not implement** `executeArtifactPublish` - simulating an assembly with no artifact store wired in (a pure replay / legacy
   * fake). The engine should then refuse content members with `ArtifactStoreUnavailable` instead of silently publishing an empty artifact.
   */
  withoutArtifactStore?: boolean;
  /** When true, publishing a content artifact returns a controlled promise (settled/rejected by the test); resolves immediately by default. */
  deferArtifactPublishes?: boolean;
  /** When true, session creation returns a controlled promise (settled by the test); resolves immediately by default. */
  deferSessions?: boolean;
  /**
   * Simulating the production driver tier resolution: at session creation the "actually resolved model" is written into the actor record,
   * exactly as bootstrap `journalActorResolvedModel` does (a persona carries only the tier; the concrete model is the host call).
   * Wiring it in is what lets the test verify the engine-side putActor does not erase this driver-owned field.
   */
  resolveModel?: (persona: PersonaSpec) => string;
  /** resolveModel needs a runId to persist (the same runId as the engine). */
  runId?: string;
}

/** Takes title from the script-given opts (the one small step the fake does that a real driver would). */
function titleOf(opts: unknown): string | undefined {
  const title = (opts as { title?: unknown } | undefined)?.title;
  return typeof title === "string" ? title : undefined;
}

export class FakeDriver implements WorkflowDriver {
  readonly startAsks: StartAskCall[] = [];
  readonly submitResponses: Array<{ instance: InstanceRef; verdict: SubmitVerdict }> = [];
  readonly cancels: InstanceRef[] = [];
  readonly sessionCreations: ActorRef[] = [];
  /** Every persona received at session creation (same order as sessionCreations). */
  readonly sessionPersonas: PersonaSpec[] = [];
  /**
   * Every seed received at session creation (same order as sessionCreations, undefined when there is none).
   * A real driver would copy the source session transcript prefix from it; the fake only records - what the engine side verifies is **what was passed**.
   */
  readonly sessionSeeds: Array<ActorSessionSeed | undefined> = [];
  readonly worldReads: WorldReadCall[] = [];
  /** Every request received for a content-artifact publish (what the engine side verifies is **what was passed**: id / version / path / opts). */
  readonly artifactPublishes: ArtifactPublishRequest[] = [];
  /** The controlled promises under deferArtifactPublishes, same order as artifactPublishes. */
  readonly artifactDeferrals: Array<Deferred<ArtifactVersionRecord>> = [];
  /**
   * The in-memory "store": `${id}@${version}` -> record. A real driver copies the bytes into the tool-artifact store;
   * the fake only keeps the record in this table - the engine does not care about bytes, it cares that the record comes back to the journal untouched.
   */
  readonly artifactStore = new Map<string, ArtifactVersionRecord>();
  readonly events: RunEvent[] = [];
  readonly sessionDeferrals: Array<Deferred<SessionRef>> = [];
  /** The dispose call count (engine contract: exactly once after settlement, later than run-settled). */
  disposeCalls = 0;
  /** The number of events already emitted at the moment dispose is called (to assert it lands after run-settled). */
  eventsAtDispose: number | undefined;

  constructor(
    readonly journal: JournalStorePort,
    private readonly options: FakeDriverOptions = {},
  ) {
    // "An assembly without an artifact store" is not a switch field but the **whole method absent**: the engine dispatches on whether the method
    // is present, so the fake must express it at the same layer, or what it tests is not the path the product takes.
    if (options.withoutArtifactStore === true) this.executeArtifactPublish = undefined;
  }

  createActorSession(
    actor: ActorRef,
    persona: PersonaSpec,
    seed?: ActorSessionSeed,
  ): Promise<SessionRef> {
    this.sessionCreations.push(actor);
    this.sessionPersonas.push(persona);
    this.sessionSeeds.push(seed);
    if (this.options.resolveModel !== undefined) {
      // The production-seam equivalent: read-modify-write, never a whole-row overwrite (persona / name are not driver fields).
      const runId = this.options.runId ?? "run";
      const existing = this.journal.getActor(runId, actor.siteId, actor.ordinal);
      this.journal.putActor({
        ...(existing ?? { runId, siteId: actor.siteId, ordinal: actor.ordinal }),
        resolvedModel: this.options.resolveModel(persona),
      });
    }
    const session: SessionRef = { id: `session:${refToString(actor)}` };
    if (this.options.deferSessions === true) {
      const d = defer<SessionRef>();
      this.sessionDeferrals.push(d);
      return d.promise;
    }
    return Promise.resolve(session);
  }

  startAsk(session: SessionRef, instance: InstanceRef, message: AskMessage): void {
    this.startAsks.push({ session, instance, message });
  }

  respondToSubmit(instance: InstanceRef, verdict: SubmitVerdict): void {
    this.submitResponses.push({ instance, verdict });
  }

  cancelAsk(instance: InstanceRef): void {
    this.cancels.push(instance);
  }

  executeWorldRead(op: WorldReadOp, args: unknown[]): Promise<unknown> {
    const d = defer<unknown>();
    this.worldReads.push({ op, args, deferred: d });
    return d.promise;
  }

  /**
   * Publishing a content artifact (Boundary B). A real driver resolves the path, reads the bytes, writes the store here; the fake only builds
   * a record from the request and keeps it in the in-memory map. **The method itself is absent by option** - with `withoutArtifactStore`
   * the whole property is undefined, which is exactly what "the assembly has no store" looks like at the type layer.
   */
  executeArtifactPublish?: (request: ArtifactPublishRequest) => Promise<ArtifactVersionRecord> = (
    request,
  ) => {
    this.artifactPublishes.push(request);
    const record: ArtifactVersionRecord = {
      id: request.id,
      kind: request.op,
      version: request.version,
      contentType: request.op === "markdown" ? "text/markdown" : "application/pdf",
      bytes: (request.content ?? request.path ?? "").length,
      uri: `forge-artifact://fake/${request.id}/${request.version}`,
      ...(request.path === undefined ? {} : { sourcePath: request.path }),
      ...(titleOf(request.opts) === undefined ? {} : { title: titleOf(request.opts) }),
      publishedAt: 1,
    };
    this.artifactStore.set(`${request.id}@${request.version}`, record);
    if (this.options.deferArtifactPublishes === true) {
      const d = defer<ArtifactVersionRecord>();
      this.artifactDeferrals.push(d);
      return d.promise;
    }
    return Promise.resolve(record);
  };

  emit(event: RunEvent): void {
    this.events.push(event);
  }

  dispose(): void {
    this.disposeCalls++;
    this.eventsAtDispose ??= this.events.length;
  }

  // ------------------------------------- assertion helpers -------------------------------------

  /** The set of instance keys that have startAsked (to assert a replay hit did not execute again). */
  startedInstanceKeys(): Set<string> {
    return new Set(this.startAsks.map((c) => refToString(c.instance)));
  }

  /** The startAsk count (filterable by instance). */
  startAskCount(instance?: InstanceRef): number {
    if (instance === undefined) return this.startAsks.length;
    const key = refToString(instance);
    return this.startAsks.filter((c) => refToString(c.instance) === key).length;
  }

  /** Collects events of one kind. */
  eventsOfType<T extends RunEvent["type"]>(type: T): Array<Extract<RunEvent, { type: T }>> {
    return this.events.filter((e) => e.type === type) as Array<Extract<RunEvent, { type: T }>>;
  }

  /** The order of instance keys whose node-settled events hit cached (for hold-rule assertions). */
  cachedSettleOrder(): string[] {
    return this.events
      .filter((e): e is Extract<RunEvent, { type: "node-settled" }> => e.type === "node-settled" && e.cached === true)
      .map((e) => refToString(e.instance));
  }
}
