/**
 * A workflow run's **user-facing artifacts** projected into one model-surface line, shared by three places:
 * the completion notification's `<artifacts>` section (background-tasks.ts), the manifest payload's `artifacts[]` (same file),
 * and `GetWorkflowRun` model text's `<artifacts>` cross-section (handlers/get-workflow-run.ts).
 *
 * WARNING on terms: artifact in this file is **output the script publishes via `artifact.*`
 * for the user to see** - a file, a stretch of markdown, or a chart / table / metric /
 * board fed by the `report` tag. It and the neighboring `workflow-artifact.ts`'s `serializeWorkflowArtifact` are **two different things**:
 * that artifact is the script's top-level return value (the engine-internal `RunSettlement.artifact`), for the model to see.
 * Both appear together in the completion notification (`<result>` and `<artifacts>`), so the files are deliberately kept apart.
 *
 * Why one line's format is written only once: all three places' reader is the same model, and forked formats would make it think the notification's artifacts and
 * `GetWorkflowRun`'s artifacts are two sets of things.
 */

/** All the facts one artifact needs on the model surface. The three places' input shapes differ; intersected, they converge into this one structure. */
interface PublishedArtifactSummary {
  id: string;
  kind: string;
  version: number;
  title?: string;
  contentType?: string;
  /** A content artifact's (file / markdown) latest version's byte count. Preset boards have no bytes. */
  bytes?: number;
  /** The count of `report` tags a preset board received (the data volume). Content artifacts: always 0. */
  itemCount?: number;
  /** The run's deliverable: the list leads with it, the row marked `primary`. */
  primary?: true;
  /** Only the deliverable's sentence enters the manifest: the completion card draws it as a row with text. */
  description?: string;
}

/** The bound of a deliverable `description` in the manifest (`ARTIFACT_CAPS.maxDescriptionLength`, same value as shared's zod). */
const WORKFLOW_ARTIFACT_DESCRIPTION_MAX_CHARS = 500;

/**
 * The deliverable leads; the rest keep their original order (stable sort). All three lists pass this step before cutting, so the cap never cuts the deliverable.
 * The port's `artifactsOf` already sorted; sorting again here is for the snapshot-and-notification path (which reads the projection's order).
 */
function primaryFirst<T extends { primary?: true }>(artifacts: readonly T[]): T[] {
  return [...artifacts].sort(
    (left, right) => Number(right.primary === true) - Number(left.primary === true),
  );
}

/** The max rows of `<artifacts>` in the completion notification. The payload cap (<= 8) and the text row count are deliberately the same value. */
export const WORKFLOW_ARTIFACTS_NOTIFICATION_MAX_LINES = 8;
/** The cap of `GetWorkflowRun`'s `<artifacts>` cross-section (bounded 32 = `ARTIFACT_CAPS`' per-run limit). */
export const WORKFLOW_ARTIFACTS_INTROSPECTION_MAX_LINES = 32;
/** The title bound in the manifest payload (`ARTIFACT_CAPS.maxTitleLength`, same value as shared's zod). */
const WORKFLOW_ARTIFACT_TITLE_MAX_CHARS = 120;
/** The id bound (`ARTIFACT_CAPS.maxIdLength`, same value as shared's zod). */
const WORKFLOW_ARTIFACT_ID_MAX_CHARS = 64;
/** The contentType bound (same value as shared's zod; no legal MIME form is anywhere near that long). */
const WORKFLOW_ARTIFACT_CONTENT_TYPE_MAX_CHARS = 255;

/** A preset board's four members: they have no bytes; their data volume is the count of report tags. */
const PRESET_ARTIFACT_KINDS: ReadonlySet<string> = new Set(["chart", "table", "metrics", "board"]);

/**
 * One artifact -> one line: `- {id} ({kind}, v{version}, {contentType}, {bytes} bytes): {title}`.
 *
 * Absent parts are omitted wholesale rather than left as an empty slot - `(file, v2, , : )` reads like broken data. A preset board swaps bytes
 * for `{n} items`: a chart's "size" is how many points it holds; a byte count means nothing to it (it has no bytes at all).
 * An absent `title` takes the colon with it (the facade's default title is the id; repeating it carries no information).
 *
 * Deliberately **no `uri`**: the model cannot read the tool-artifact store. For content, go through `GetWorkflowRun`, or have
 * a subagent read the original path in the workspace.
 */
export function formatPublishedArtifactLine(artifact: PublishedArtifactSummary): string {
  // `primary` follows the kind: `- report (markdown, primary, v2, ...)` - from it the model knows which piece to hand the user first.
  const parts = artifact.primary === true ? [artifact.kind, "primary"] : [artifact.kind];
  parts.push(`v${artifact.version}`);
  if (artifact.contentType !== undefined && artifact.contentType.length > 0) {
    parts.push(artifact.contentType);
  }
  if (PRESET_ARTIFACT_KINDS.has(artifact.kind)) {
    if (artifact.itemCount !== undefined) {
      parts.push(`${artifact.itemCount} item${artifact.itemCount === 1 ? "" : "s"}`);
    }
  } else if (artifact.bytes !== undefined) {
    parts.push(`${artifact.bytes} bytes`);
  }
  const head = `- ${artifact.id} (${parts.join(", ")})`;
  const title = artifact.title?.trim();
  return title === undefined || title.length === 0 ? head : `${head}: ${title}`;
}

/** The three things an `<artifacts count shown>` section needs, same shape as the `<reports>` section. */
interface WorkflowArtifactsNotificationSection {
  /** The **true total count** (not the listed row count). */
  count: number;
  /** The actually listed row count; smaller than count means the list is partial. */
  shown: number;
  preview: string;
}

/**
 * The artifact list -> the completion notification / `GetWorkflowRun`'s `<artifacts>` section.
 *
 * Same rules as `<reports>`: `count` is always the true total, and `count != shown` is the signal "the list is partial; the full set is retrievable
 * via run id". Zero items returns `undefined`; the caller accordingly omits the whole section - no empty `<artifacts>` section is sent.
 */
export function buildWorkflowArtifactsNotificationSection(
  artifacts: readonly PublishedArtifactSummary[] | undefined,
  maxLines: number,
): WorkflowArtifactsNotificationSection | undefined {
  if (artifacts === undefined || artifacts.length === 0) return undefined;
  const lines = primaryFirst(artifacts).slice(0, maxLines).map(formatPublishedArtifactLine);
  return { count: artifacts.length, shown: lines.length, preview: lines.join("\n") };
}

/** One entry of the manifest payload (`WorkflowNotificationMeta.artifacts`). Shared's zod carries the same bounds. */
interface WorkflowArtifactManifestEntry {
  id: string;
  kind: "file" | "markdown" | "chart" | "table" | "metrics" | "board";
  title?: string;
  version: number;
  contentType?: string;
  primary?: true;
  /** Only on the `primary` entry (the completion card's deliverable row reads it; the other chips cannot hold it and need not). */
  description?: string;
}

/**
 * The manifest payload's `artifacts` and `artifactsTruncated`.
 *
 * **Same source, different shape** from the section above: the GUI renders each entry as a chip (icon + truncated title), so the payload carries
 * structured fields instead of one assembled line; `bytes` / `itemCount` deliberately stay out of the payload - a chip cannot hold them, and the side panel
 * shows everything on click. Truncation finishes **before construction**: the payload travels with the turnHeader row over the protocol, and over the bound zod refuses the whole row at persistence.
 *
 * Entries whose `kind` is outside the six literals are dropped whole (no guessing, no normalizing): a chip of unknown kind has no
 * icon to draw in the GUI, and passing it through would get the whole payload refused by zod, taking the other chips down with it.
 *
 * Zero items returns `undefined`; the caller accordingly omits both fields together.
 */
export function buildWorkflowArtifactsManifestSection(
  artifacts: readonly PublishedArtifactSummary[] | undefined,
): { artifacts: WorkflowArtifactManifestEntry[]; artifactsTruncated?: true } | undefined {
  if (artifacts === undefined || artifacts.length === 0) return undefined;
  const entries: WorkflowArtifactManifestEntry[] = [];
  // The deliverable enters the list first: the cap of 8 can never cut it.
  for (const artifact of primaryFirst(artifacts)) {
    if (entries.length >= WORKFLOW_ARTIFACTS_NOTIFICATION_MAX_LINES) break;
    const kind = manifestArtifactKind(artifact.kind);
    // id is a chip's identity key; truncating it fabricates a nonexistent artifact - over the bound the whole entry drops, same rule as unknown kind.
    // Both are "one bad row must not take the other chips down with it": passing through would get the whole payload refused by zod.
    if (kind === undefined || artifact.id.length === 0) continue;
    if (artifact.id.length > WORKFLOW_ARTIFACT_ID_MAX_CHARS) continue;
    // The version is one of a chip's locating keys; shared's zod requires a positive integer; non-positive likewise drops the whole entry.
    if (!Number.isInteger(artifact.version) || artifact.version < 1) continue;
    const title = artifact.title?.trim();
    // contentType is mere decoration on a chip; over the bound, that one key drops, not the whole entry.
    const contentType =
      artifact.contentType !== undefined &&
      artifact.contentType.length <= WORKFLOW_ARTIFACT_CONTENT_TYPE_MAX_CHARS
        ? artifact.contentType
        : undefined;
    const description = artifact.primary === true ? artifact.description?.trim() : undefined;
    entries.push({
      id: artifact.id,
      kind,
      ...(title === undefined || title.length === 0
        ? {}
        : { title: title.slice(0, WORKFLOW_ARTIFACT_TITLE_MAX_CHARS) }),
      version: artifact.version,
      ...(contentType === undefined ? {} : { contentType }),
      ...(artifact.primary === true ? { primary: true as const } : {}),
      ...(description === undefined || description.length === 0
        ? {}
        : { description: description.slice(0, WORKFLOW_ARTIFACT_DESCRIPTION_MAX_CHARS) }),
    });
  }
  if (entries.length === 0) return undefined;
  // Truncation is honest: what the cap cut and what the kind filter dropped both count as "more not drawn" - the criterion is therefore
  // "fewer drawn than the total", not "the cap was hit".
  const truncated = entries.length < artifacts.length;
  return { artifacts: entries, ...(truncated ? { artifactsTruncated: true as const } : {}) };
}

const MANIFEST_ARTIFACT_KINDS: readonly WorkflowArtifactManifestEntry["kind"][] = [
  "file",
  "markdown",
  "chart",
  "table",
  "metrics",
  "board",
];

function manifestArtifactKind(kind: string): WorkflowArtifactManifestEntry["kind"] | undefined {
  return MANIFEST_ARTIFACT_KINDS.find((known) => known === kind);
}

/**
 * Artifacts on the snapshot / port detail -> this module's input shape. `bytes` lives only on version entries (the port's top level deliberately omits it),
 * so it is taken from the **latest version** - exactly the version the list describes.
 *
 * The shape is defensively checked all the same: the input arrives across packages (a port implementation, or a cold-restored row), and one bad entry must not vanish the whole
 * section. Malformed entries are skipped whole.
 */
export function toPublishedArtifactSummaries(
  value: unknown,
): PublishedArtifactSummary[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const summaries: PublishedArtifactSummary[] = [];
  for (const entry of value) {
    if (entry === null || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : undefined;
    const kind = typeof record.kind === "string" ? record.kind : undefined;
    const version = typeof record.version === "number" ? record.version : undefined;
    if (id === undefined || kind === undefined || version === undefined) continue;
    const versions = Array.isArray(record.versions) ? record.versions : undefined;
    const latest = versions?.[versions.length - 1];
    const bytes =
      latest !== null &&
      typeof latest === "object" &&
      typeof (latest as Record<string, unknown>).bytes === "number"
        ? ((latest as Record<string, unknown>).bytes as number)
        : undefined;
    summaries.push({
      id,
      kind,
      version,
      ...(typeof record.title === "string" ? { title: record.title } : {}),
      ...(typeof record.contentType === "string" ? { contentType: record.contentType } : {}),
      ...(bytes === undefined ? {} : { bytes }),
      ...(typeof record.itemCount === "number" ? { itemCount: record.itemCount } : {}),
      ...(record.primary === true ? { primary: true as const } : {}),
      ...(typeof record.description === "string" ? { description: record.description } : {}),
    });
  }
  return summaries.length === 0 ? undefined : summaries;
}
