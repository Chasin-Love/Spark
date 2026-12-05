/**
 * The NDJSON wire protocol (the transport encoding of Boundary A).
 *
 * The sandbox child process and the parent harness communicate over newline-delimited JSON on stdio. This module is the **single source of truth**,
 * describing the kind and fields of every message; the child-process source (the inlined string of child-source.ts) mirrors these
 * shapes by hand - it cannot import this module (running inlined into the entry file via `toString()`), so the two must change together. The parent side
 * imports these types directly, keeping the bridge code strictly typed.
 *
 * Direction conventions:
 *   child -> parent: create-actor (fire-and-forget) / request (ask/world-read/publish-artifact/hole, answerable) /
 *                   event（log、report、declare-artifact）/ complete
 *   parent -> child: response (answers request, carrying the latest budget snapshot)
 *
 * Why create-actor is not request/response: Boundary A requires `createActor` to return the handle **synchronously**. The child cannot wait a round-trip for a synchronous return, so it synchronously mints a
 * child-local handle (`local#N`) and fires-and-forgets a create-actor, and the parent finishes the local->engine ActorId mapping in stdio FIFO order before
 * handling any ask referencing that handle (the parent create-actor handling is purely synchronous).
 */

import type { ArtifactContentOp, ArtifactPresetOp, WorldReadOp } from "@spark/dynamic-workflow";

// ————————————————————————————————————————————————————————————————
// The wire shape of a structured error
// ————————————————————————————————————————————————————————————————

/**
 * The error shape crossing the boundary. An ask refusal (WorkflowError) crosses in it, and the child rebuilds an Error carrying
 * `code`/`violations`/`finalText` inside the sandbox from it, so the script try/catch can handle it structurally.
 * Model-side errors never cross: they are either retried inside the runtime,
 * or they stop the whole run; the script never sees them.
 */
export interface WireError {
  name: string;
  message: string;
  code?: string;
  violations?: unknown[];
  finalText?: string;
  stack?: string;
}

// ————————————————————————————————————————————————————————————————
// child → parent
// ————————————————————————————————————————————————————————————————

/** Synchronous actor creation: fire-and-forget; the parent builds the local->ActorId mapping by FIFO before later asks. */
export interface CreateActorMessage {
  kind: "create-actor";
  localId: string;
  siteId: string;
  name?: string;
  persona?: unknown;
}

/**
 * An answerable host call: ask, world-read, or **publishing a content product**.
 *
 * The two product families part ways here: a content member (`file`/`markdown`) is an
 * effect - the script awaits it and must be able to catch its refusal, so it goes request/response; a preset member is a declaration, returning
 * void, going through the event channel below.
 */
export interface RequestMessage {
  kind: "request";
  id: string;
  /**
   * `hole`: the script reached an unfilled hole (docs/execution-engine.md "Holes"). The parent parks it through the engine
   * until the main agent fills it, then answers with `{code}`; the parked branch is one in-flight request, sibling branches keep running, stall detection stays silent.
   */
  type: "ask" | "world-read" | "publish-artifact" | "hole";
  siteId: string;
  /** ask only: the child-local actor handle. */
  actor?: string;
  /** ask only: the instruction body. */
  instructions?: string;
  /** hole only: the literal name of the hole. */
  name?: string;
  /** hole only: the hint for the main agent (cut to 4000 chars before the engine records). Absent means the author wrote none. */
  prompt?: string;
  /** world-read only: the op (the vocabulary derives from the world-read registry; adding a primitive does not change this file). */
  op?: WorldReadOp;
  /**
   * publish-artifact only: the op of a content member. **Deliberately a separate field from `op`** rather than widening `op` into
   * the union of two vocabularies: after widening, the parent dispatch would hold a value that must be narrowed again, and the only basis
   * for narrowing would be `type` - exactly what the two fields each say. Two registries, two fields, nobody guesses.
   */
  artifactOp?: ArtifactContentOp;
  /**
   * world-read only: the **positional argument array**. lowering packs the script call-site arguments verbatim, this layer passes them verbatim,
   * and arity and validation belong to the driver.
   * A single-argument `arg?: string` cannot hold multi-arg/no-arg ops (`files.grep(pattern, glob?)`, `git.status()`).
   */
  args?: unknown[];
}

/**
 * Fire-and-forget events, discriminated by `type`. All three need no answer, but **durability differs**: a lost `log` is a lost line of
 * chatter, while a lost `report` is a lost finding (the parent journals it), so the event channel FIFO order is
 * load-bearing for report - the parent journals what arrived.
 *
 * `declare-artifact` rides the same channel as report, and **must**: a tagged report is legal only after
 * its preset declaration has reached the parent (otherwise the engine fails the whole run with `ArtifactUndeclared`).
 * The script declares first and reports after, and the same FIFO guarantees the parent sees them in that order too. Making the declaration
 * an answerable request would not improve this, only add a wait to a facade member that returns void synchronously.
 */
export type EventMessage =
  | LogEventMessage
  | ReportEventMessage
  | DeclareArtifactEventMessage
  | PhaseEnteredEventMessage;

/**
 * Control flow passed a `phase("...")` marker. Goes through the event channel: the script never awaits it; no site, no journal, the parent only has the engine emit one
 * `phase-entered`. Arrival order is load-bearing all the same - "enter B, then dispatch the asks inside B" is the basis of the timeline lighting.
 */
export interface PhaseEnteredEventMessage {
  kind: "event";
  type: "phase-entered";
  /** The author own words, with both ends trimmed by lowering. */
  name: string;
}

/** A progress message: no site, no journal. */
export interface LogEventMessage {
  kind: "event";
  type: "log";
  message: string;
}

/**
 * One intermediate result. Goes through the event channel rather than request/response, because the script never awaits it; but unlike `log`,
 * the parent persists it as one `dwf_node` row by `siteId` x ordinal.
 */
export interface ReportEventMessage {
  kind: "event";
  type: "report";
  siteId: string;
  item: unknown;
  /**
   * The product tag (`report(item, "perf")`): which preset product this item also feeds. Absent means untagged
   * (JSON.stringify drops an undefined key wholesale, so on the wire it is "no such key").
   */
  artifactId?: string;
}

/**
 * One **preset product declaration** (`artifact.chart` etc.). Goes through the event channel rather than request/response, because the
 * facade member returns void synchronously - the script never awaits it. The parent persists one `dwf_node` row by `siteId` x ordinal
 * (idempotent repeat declarations excepted), so the arrival order of this message is load-bearing too (see {@link EventMessage}).
 */
export interface DeclareArtifactEventMessage {
  kind: "event";
  type: "declare-artifact";
  siteId: string;
  op: ArtifactPresetOp;
  /** The positional argument array (`[id, spec]`), packed verbatim by lowering and passed verbatim by this layer. */
  args: unknown[];
}

/** The script execution terminal: a top-level artifact or a throw. */
export interface CompleteMessage {
  kind: "complete";
  ok: boolean;
  value?: unknown;
  error?: WireError;
}

/** All child -> parent messages. */
export type ChildMessage = CreateActorMessage | RequestMessage | EventMessage | CompleteMessage;

// ————————————————————————————————————————————————————————————————
// parent → child
// ————————————————————————————————————————————————————————————————

/** The answer to one request. */
export interface ResponseMessage {
  kind: "response";
  id: string;
  ok: boolean;
  value?: unknown;
  error?: WireError;
}

/** All parent -> child messages. */
export type ParentMessage = ResponseMessage;

/**
 * The child-process initial payload. Inlined into the entry file as a JSON literal (`renderChildEntry` of child-source.ts),
 * no longer via argv / base64: the Windows command-line ceiling is 32,767 chars.
 */
export interface ChildPayload {
  /** The lowered script async function body (the only free identifier is `__host`). */
  lowered: string;
  /**
   * The actual arguments of this run, injected into the sandbox as the **frozen** `args` global (lowering rewrites `args` reads in the script
   * into `__host.args`).
   *
   * Crosses the boundary once at spawn, never updated after - arguments are constant for the whole run lifetime. Absent reads as
   * `{}`: inline runs and old journal
   * rows both take this path, so an `args.x` in the script is always a legal property read, never a crash.
   */
  args?: Record<string, unknown>;
  /**
   * The identity of this run, injected into the sandbox as the **frozen** `run` global (lowering rewrites `run` reads in the script into
   * `__host.run`). `resumedFrom` is the predecessor run id of an amendment: read back from the journal by the caller at resume,
   * the same value across both incarnations - if the script splices it into an ask instruction, a changed value breaks the replay hash of the same run.
   */
  run: { id: string; resumedFrom?: string };
  /**
   * The heap ceiling (MB). **Effective only on the argsPrefix (SEA self re-exec) path**: that path cannot carry
   * `--max-old-space-size`, so the entry file, seeing no flag in `execArgv`, sets `v8.setFlagsFromString` itself
   * best-effort. The default path works through the real Node flag, and the entry file skips this field when it sees the flag.
   * Effect not guaranteed (V8 may ignore a flag already consumed at startup); recorded as an SEA limitation.
   */
  maxOldSpaceSizeMb?: number;
}
