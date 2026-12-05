/**
 * The artifact cap constants.
 *
 * Note on terminology: the artifacts here are **user-facing products** - the files /
 * markdown / preset boards the script publishes for the user to see via `artifact.*`, not the engine-internal artifact (`RunSettlement.artifact`,
 * the typed output value of `analysis/artifact-types.ts`, the top-level return value meant for the model).
 *
 * Its own module like `report-caps.ts` / `world-read-caps.ts`, for the same reason: the **enforcement side of these numbers
 * is split** - the id count and version count are enforced by the engine core (only it knows how many versions of this id the journal already holds),
 * the byte counts and text lengths by the driver (only it can read the file and write into the store). Placing them in either side module would make
 * readers believe they are enforced by the same side; and since the numbers are contract on both sides, they must live in the pure package with names,
 * so engine tests and driver tests assert against one shared set of constants instead of copying one each.
 *
 * The overflow policy **splits by member family** (error codes): content members (`file` / `markdown`) return
 * promises, so the script has somewhere to catch, and overflow is a **node-level rejection** (`ArtifactTooLarge` /
 * `ArtifactVersionCapExceeded` / `ArtifactCapExceeded`); preset members return void, with no rejection channel,
 * so the same caps are failRun in that family. The same argument as the world-read / report boundary.
 */

/** The artifact count, size and text caps. The numbers are the contract (see the top of this module). */
export const ARTIFACT_CAPS = {
  /** How many distinct artifact ids one run may have at most. */
  maxArtifactsPerRun: 32,
  /** How many versions a single id may publish at most (each successful publish of a content member = one version). */
  maxVersionsPerArtifact: 16,
  /** The maximum bytes of `artifact.file` (same value as PROTOCOL_V4_LIMITS.attachmentMaxBytes). */
  maxFileBytes: 20 * 1024 * 1024,
  /** The maximum bytes of `artifact.markdown` (UTF-8). */
  maxMarkdownBytes: 256 * 1024,
  /** The maximum characters of `opts.title`. */
  maxTitleLength: 120,
  /** The maximum characters of `opts.description`. */
  maxDescriptionLength: 500,
  /** The maximum bytes of a preset spec after canonical JSON. */
  maxSpecSerializedBytes: 8 * 1024,
  /** The maximum characters of an artifact id. */
  maxIdLength: 64,
} as const;

/**
 * The legal character set of an artifact id: `[A-Za-z0-9_.-]`, non-empty.
 *
 * Why this narrow: an id is a **cross-surface identity** - the journal `dwf_node.artifact_id` column, the store
 * `toolCallId`, the params of a v4 query, and the side-panel tab key all key on it. A slash, a space or a percent sign
 * becomes an escaping dispute in any one of them, and one escaping dispute resolved in four places is four answers.
 *
 * No `g` flag: a regex with `g` keeps `lastIndex` between `test` calls, and the same id tested twice in a row would get different answers.
 */
export const ARTIFACT_ID_PATTERN = /^[A-Za-z0-9_.-]+$/;
