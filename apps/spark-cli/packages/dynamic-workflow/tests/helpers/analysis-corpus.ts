/**
 * The diagnostic filter of the analysis corpus (tests/graphs/** and the inline scripts of the analysis tests).
 *
 * Corpus scripts are **never executed**: their whole purpose is pinning the static-analysis products (site graph, actor graph, causal graph).
 * And 9006 (static actor names inside a fan-out body, see src/analysis/actor-names.ts) speaks of a purely
 * **runtime** thing - such a script would hit DuplicateActorName when run. The two are orthogonal, so the corpus is exempt from it.
 *
 * Why not change the corpus (rewriting every `agent("w")` into `` agent(`w-${item}`) ``): that would move 26 fixtures
 * wholesale onto the **other** code path of `ActorSite.namePattern`, regenerating about 78 goldens along the way,
 * while "static names in a fan-out" is exactly the shape the analyzer must keep handling correctly (`ActorNode.family` and actor
 * labels both render from it). Deleting analyzer coverage for one authoring rule is backwards.
 *
 * The exemption targets **only 9006**: 9005 (two literal duplicates) must still be zero in the corpus - it is a statically certain fact,
 * independent of whether the script runs. The two clauses are two codes precisely so this can exempt precisely without matching message text.
 */

import type { CompileDiagnostic } from "../../src/index.js";
import { FANOUT_ACTOR_NAME_CODE } from "../../src/analysis/actor-names.js";

/** The diagnostics the corpus cares about: everything except 9006 (corpus scripts do not run, so 9006 does not apply). */
export function corpusDiagnostics(diagnostics: CompileDiagnostic[]): CompileDiagnostic[] {
  return diagnostics.filter((d) => d.code !== FANOUT_ACTOR_NAME_CODE);
}
