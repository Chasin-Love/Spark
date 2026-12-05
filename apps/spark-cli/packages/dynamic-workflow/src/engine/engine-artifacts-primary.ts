/**
 * Split reason: engine-artifacts.ts hit the oxlint max-lines limit (400 lines). What split out is one complete
 * concept - the **deliverable flag** (`primary`): at most one id per run carries it (docs/dynamic-workflow/authoring.md
 * "Ids, tags and versions"), and both the content-member and preset-member families ask the same set of criteria at admission, so it always
 * deserved its own module instead of scattering through the publish path.
 *
 * All three functions are **pure**: they only read `state.artifacts` (derived from journal rows, naturally consistent after resume),
 * persisting nothing and emitting no event - the caller takes the criteria and decides itself whether to reject or failRun.
 */

import type { EngineState } from "./engine-state.js";
import type { InstanceRef } from "./types.js";
import { refToString } from "./types.js";

/** The current primary id of this run (at most one); undefined when none. Derived from `state.artifacts`, naturally consistent after resume. */
export function primaryArtifactId(state: EngineState): string | undefined {
  for (const [id, idState] of state.artifacts) if (idState.primary) return id;
  return undefined;
}

/** `id` wants to be primary while **another** id already is => returns that id; otherwise undefined (does not want it / it is itself). */
export function primaryConflict(
  state: EngineState,
  id: string,
  primary: boolean,
): string | undefined {
  if (!primary) return undefined;
  const holder = primaryArtifactId(state);
  return holder === undefined || holder === id ? undefined : holder;
}

export function primaryConflictMessage(
  id: string,
  holder: string,
  fix: string,
  instance: InstanceRef | undefined,
): string {
  const where = instance === undefined ? "" : ` (at ${refToString(instance)})`;
  return (
    `Cannot mark "${id}" as primary${where}: "${holder}" is already this run's primary artifact. ` +
    `A run has one deliverable; ${fix}, or publish it as a new version of "${holder}".`
  );
}
