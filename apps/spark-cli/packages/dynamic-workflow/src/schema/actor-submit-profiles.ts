import type { SiteGraph } from "../analysis/types.js";
import { interpret } from "../analysis/interpret.js";
import { projectSiteGraph } from "../analysis/graph.js";
import type { SiteTable } from "../analysis/sites.js";
import type { WorkflowProgram } from "../compiler/compile.js";
import type { AskSpec } from "../engine/types.js";
import { canonicalJson } from "../engine/hash.js";
import type { JsonSchema } from "./types.js";

/**
 * The **submit profile** of each actor site: decides which `submit_result` tool that actor subagent session gets.
 *
 * - `untyped`: every ask that can land on this actor is untyped (or it has no ask at all) -> submit_result is not registered.
 * - `mono`: the schemas of the typed asks that can land on this actor are **all the same** (canonical-JSON equal; untyped asks may
 *   mix in) -> the tool declaration is `{ result: schema }`, frozen for that actor and invariant across asks, hence cache-neutral.
 * - `generic`: the typed asks have more than one schema -> today generic tool plus the per-ask schema trailer.
 *
 * Why compile-time rather than runtime: the tool block renders at the very front of the prompt, and swapping the schema per ask would knock out
 * that actor whole cache prefix. Only when "the schema is invariant across the entire actor lifetime"
 * is decidable at compile time is the typed tool free; when undecidable, fall back to generic, with behavior byte-for-byte equivalent.
 */
export type ActorSubmitProfile =
  | { kind: "untyped" }
  | { kind: "mono"; schema: JsonSchema }
  | { kind: "generic" };

/** The profile when absent / undecidable: today behavior. */
export const GENERIC_SUBMIT_PROFILE: ActorSubmitProfile = { kind: "generic" };

/**
 * Derives the submit profile of each actor site from the site graph and the ask specs. A pure function.
 *
 * **The reliability rule**: the ask->actor binding takes the may-set on the site graph (`SiteNode.actors`). As long as **any one**
 * ask site has an empty actor set (the receiver unresolved), analysis cannot say where that ask lands - and
 * **every** actor is then marked `generic`. Deliberately conservative: a typed ask landing on an `untyped` subagent
 * has no tool to submit with and can only exhaust nudges into failure; better to save a little less cache than to remove a tool on an incomplete graph.
 * Likewise, when an ask actor set has multiple members (a receiver on a conditional branch), its schema counts into every member.
 *
 * askSpecs missing an ask site likewise falls back to generic wholesale: the site table and the specs come from the same compilation, so an absence can only be
 * a wiring mistake, and nothing is guessed here (the engine side hard-fails on it with MissingAskSpec; here it only needs not amplifying).
 *
 * The returned table covers every actor site in `graph.actors`.
 */
export function deriveActorSubmitProfiles(
  graph: SiteGraph,
  askSpecs: ReadonlyMap<string, AskSpec>,
): Map<string, ActorSubmitProfile> {
  const profiles = new Map<string, ActorSubmitProfile>();
  const actorIds = graph.actors.map((actor) => actor.id);

  // The typed schemas collected per actor, deduped by canonical JSON (the same schema object is synthesized once per ask site,
  // with different references but identical content, so comparison must be by content).
  const schemasByActor = new Map<string, Map<string, JsonSchema>>();
  for (const id of actorIds) schemasByActor.set(id, new Map());

  for (const node of graph.nodes) {
    if (node.kind !== "ask") continue;
    const actors = node.actors ?? [];
    const spec = askSpecs.get(node.id);
    if (actors.length === 0 || spec === undefined) {
      for (const id of actorIds) profiles.set(id, GENERIC_SUBMIT_PROFILE);
      return profiles;
    }
    if (!spec.typed) continue;
    const schema = spec.schema as JsonSchema;
    const key = canonicalJson(schema);
    for (const actorId of actors) {
      // An actor id in the site graph is necessarily inside graph.actors; defensively add a bucket rather than silently skip.
      let bucket = schemasByActor.get(actorId);
      if (bucket === undefined) {
        bucket = new Map();
        schemasByActor.set(actorId, bucket);
      }
      bucket.set(key, schema);
    }
  }

  for (const [actorId, bucket] of schemasByActor) {
    if (bucket.size === 0) profiles.set(actorId, { kind: "untyped" });
    else if (bucket.size === 1)
      profiles.set(actorId, { kind: "mono", schema: [...bucket.values()][0]! });
    else profiles.set(actorId, GENERIC_SUBMIT_PROFILE);
  }
  return profiles;
}

/**
 * The "compile once" convenience entry: on the **same** {@link WorkflowProgram} that built the site table and synthesized the schemas, interpret
 * and project the site graph (exactly the two steps analyzeWorkflowScript runs), then derive the profiles. For the run submit path,
 * sparing it from assembling interpret + projectSiteGraph itself (neither is on the package public surface).
 */
export function deriveActorSubmitProfilesFor(
  workflow: WorkflowProgram,
  table: SiteTable,
  askSpecs: ReadonlyMap<string, AskSpec>,
): Map<string, ActorSubmitProfile> {
  return deriveActorSubmitProfiles(projectSiteGraph(interpret(workflow, table)), askSpecs);
}
