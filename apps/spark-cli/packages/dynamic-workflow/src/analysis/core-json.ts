import type { OrderTrace } from "./causality-order.js";
import type { AnalysisCore, CoreSites } from "./core.js";
import type { TaintOcc } from "./domain.js";

/**
 * The JSON codec of `AnalysisCore`.
 *
 * core itself is already position-free plain data; the only thing blocking `JSON.stringify` is the `Map`s in `facts.*` and `types.*`
 * - they would serialize into `{}`. Here each Map is swapped for an **ordered** `[key, value][]`:
 * the array preserves insertion order, and decoding restores it verbatim with `new Map(entries)`, so `serializeCore(decode(encode(c)))`
 * is byte-identical to `serializeCore(c)`, and the graph the projection computes over the frozen artifact matches the export moment.
 *
 * `sites` and `trace` contain only plain objects, arrays and optional fields, passing through as-is: `JSON.stringify` drops properties valued
 * `undefined`, and the decoder does **not** add them back - projection judges entirely by "field absent" rather than "field is
 * undefined", the two shapes being equivalent. The single exception is the value of `joinPortTypes`: an `(string | undefined)[]`
 * `undefined` landing in an array would be written by JSON as `null`, so the encoder writes `null` explicitly and the decoder swaps back
 * `undefined`, keeping the "that port type is unknowable" hole `undefined` rather than `null` after the round trip.
 */

/** Ordered Map entries: array order is the Map insertion order. */
export type MapEntries<V> = [string, V][];

export interface AnalysisCoreJson {
  /** The format version; the decoder only accepts versions it knows, throwing rather than guessing on the rest. */
  version: 1;
  sites: CoreSites;
  facts: {
    askData: MapEntries<TaintOcc[]>;
    askActor: MapEntries<TaintOcc[]>;
    worldReadData: MapEntries<TaintOcc[]>;
    joinIn: MapEntries<TaintOcc[]>;
    fanoutIn: MapEntries<TaintOcc[]>;
    /** The hole-hint sink (added 2026-09-28); sample packs frozen earlier lack this key, decoded as an empty table. */
    holeData?: MapEntries<TaintOcc[]>;
    returnData: TaintOcc[];
  };
  trace: OrderTrace;
  types: {
    siteType: MapEntries<string>;
    /** A hole in port types (`undefined`) is `null` here - a JSON array has no `undefined`. */
    joinPortTypes: MapEntries<(string | null)[]>;
  };
}

const VERSION = 1;

/** Turns core into a plain object ready for `JSON.stringify`; `sites` and `trace` share the original references. */
export function encodeAnalysisCore(core: AnalysisCore): AnalysisCoreJson {
  return {
    facts: {
      askActor: [...core.facts.askActor],
      askData: [...core.facts.askData],
      fanoutIn: [...core.facts.fanoutIn],
      holeData: [...core.facts.holeData],
      joinIn: [...core.facts.joinIn],
      returnData: core.facts.returnData,
      worldReadData: [...core.facts.worldReadData],
    },
    sites: core.sites,
    trace: core.trace,
    types: {
      joinPortTypes: [...core.types.joinPortTypes].map(([id, ports]) => [
        id,
        ports.map((port) => (port === undefined ? null : port)),
      ]),
      siteType: [...core.types.siteType],
    },
    version: VERSION,
  };
}

/** Rebuilds core from the JSON form (Maps keep their original insertion order). An unknown version throws a plain `Error`. */
export function decodeAnalysisCore(json: AnalysisCoreJson): AnalysisCore {
  if (json.version !== VERSION) {
    throw new Error(`unsupported AnalysisCoreJson version ${String(json.version)} (expected ${VERSION})`);
  }
  return {
    facts: {
      askActor: new Map(json.facts.askActor),
      askData: new Map(json.facts.askData),
      fanoutIn: new Map(json.facts.fanoutIn),
      holeData: new Map(json.facts.holeData ?? []),
      joinIn: new Map(json.facts.joinIn),
      returnData: json.facts.returnData,
      worldReadData: new Map(json.facts.worldReadData),
    },
    // The hole site table is likewise a later-added key: old sample packs decode as "no holes".
    sites: { ...json.sites, holes: json.sites.holes ?? [] },
    trace: json.trace,
    types: {
      joinPortTypes: new Map(
        json.types.joinPortTypes.map(([id, ports]) => [id, ports.map((port) => (port === null ? undefined : port))]),
      ),
      siteType: new Map(json.types.siteType),
    },
  };
}
