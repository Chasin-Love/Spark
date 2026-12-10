/**
 * The serialization rules for workflow run artifacts, shared by two places in core: the completion notification's `<result>` (background-tasks.ts)
 * and the `resultText` on the runtime task entry (background-task-registry.ts, TaskOutput's sole source).
 *
 * The implementation **moved to `@spark/contracts`** (`interfaces/dynamic-workflow-run.port.ts`, the same seam as
 * `boundDynamicWorkflowRunEventPayload`), because it gained a third consumer: bootstrap's v4
 * projection needs the same rule to compute `workflowRuns.reports[].preview` (the detail page's Results area). Bootstrap cannot
 * import core's internal modules, and copying the serialization rules is exactly the source of "the same value looking different in the notification and on the panel".
 * A re-export stays here so core's two import sites stay put.
 */
import {
  serializeWorkflowArtifact,
  type BackgroundResultOriginMeta,
  type DynamicWorkflowRunError,
  type DynamicWorkflowRunStopReason,
  type DynamicWorkflowRunSnapshot,
  type ExecutionPort,
  type SubagentTaskSnapshot,
  type WorkflowTaskSnapshot,
  type WorkflowNotificationMeta,
} from "@spark/contracts";
import type { ExecutableToolCall } from "../types.js";
import { isRecord } from "./utils.js";
import {
  buildWorkflowArtifactsManifestSection,
  toPublishedArtifactSummaries,
} from "./workflow-published-artifacts.js";

export { serializeWorkflowArtifact };

/**
 * The budget of the `<reports>` section in the completion notification: the whole section caps at this many characters.
 *
 * The notification side already has a 120k total truncation, but that is the **last** gate: what it cuts first are the fields that come later. Snapshot-carried
 * incremental artifacts can number 256 (`DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS`); left to sprawl, they would squeeze `<result>` and
 * `<error>` out of the notification - and those two are what the model must see first. So this section carries its own budget.
 */
const WORKFLOW_REPORTS_PREVIEW_MAX_CHARS = 8_000;
/** The per-item bound. One 32KB artifact should not eat the whole section's budget, leaving none of the next ten a way in. */
const WORKFLOW_REPORT_ITEM_MAX_CHARS = 2_000;

interface WorkflowReportsNotificationSection {
  /** The **true total count** (not the count in the preview). */
  count: number;
  /** The count actually given in the preview; smaller than count means the preview is partial. */
  shown: number;
  preview: string;
}

/**
 * A journal report entry -> the completion notification's `<reports>` section (common to completed / failed / cancelled).
 *
 * Truncation and counting **both matter**: the count is the signal telling the main agent "the preview is partial; the full set is retrievable via run id".
 * A preview alone would make the model think it saw everything; a count alone returns no artifact at all.
 *
 * `total` is the run's true total count (the snapshot's `reportCount`); `items` is only its first few (the snapshot cuts at
 * 256). Absent, it falls back to `items.length` - old snapshots lack the field, and then `items` was everything.
 *
 * Zero items returns `undefined`; the caller accordingly omits the whole section - no empty `<reports>` section is sent.
 */
export function buildWorkflowReportsNotificationSection(
  items: readonly unknown[] | undefined,
  total?: number,
): WorkflowReportsNotificationSection | undefined {
  if (items === undefined || items.length === 0) return undefined;

  const lines: string[] = [];
  let used = 0;
  for (const [index, item] of items.entries()) {
    const text = clip(serializeWorkflowArtifact(item) ?? "", WORKFLOW_REPORT_ITEM_MAX_CHARS);
    const line = `[${index + 1}] ${text}`;
    // At least one item: one overlong artifact beats "11 reported, none visible".
    if (lines.length > 0 && used + line.length + 1 > WORKFLOW_REPORTS_PREVIEW_MAX_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }

  return {
    count: Math.max(total ?? 0, items.length),
    shown: lines.length,
    preview: lines.join("\n"),
  };
}

/**
 * The `<reports>` section of the manifest payload (`WorkflowNotificationMeta.reports`). Same source and same per-item serialization (`serializeWorkflowArtifact`) as the
 * **notification text** section above, only producing a **string[]**
 * rather than one concatenated text - the GUI renders the manifest item by item into numbered previews, and concatenation would make it split them again.
 *
 * The bounds deliberately differ from the notification-text section: here <=500 per item, at most 8 items (synced with shared's `workflowNotificationMetaSchema` - over the bound, zod refuses the turnHeader row at persistence).
 * `count` is always the **true total**: `count != shown` is the signal "preview partial, full set retrievable via run id".
 *
 * `total` is synonymous with the notification section (the snapshot's `reportCount`, falling back to `items.length` when absent).
 *
 * Zero items returns `undefined`; the caller accordingly omits the whole field.
 */
export function buildWorkflowReportsManifestSection(
  items: readonly unknown[] | undefined,
  total?: number,
): { count: number; shown: number; preview: string[] } | undefined {
  if (items === undefined || items.length === 0) return undefined;

  const preview: string[] = [];
  for (const item of items) {
    if (preview.length >= WORKFLOW_NOTIFICATION_REPORTS_MAX_ITEMS) break;
    preview.push(
      clip(serializeWorkflowArtifact(item) ?? "", WORKFLOW_NOTIFICATION_REPORT_ITEM_MAX_CHARS),
    );
  }
  return { count: Math.max(total ?? 0, items.length), shown: preview.length, preview };
}

/** The per-item artifact preview bound in the manifest payload (shared schema: <=500 chars). */
const WORKFLOW_NOTIFICATION_REPORT_ITEM_MAX_CHARS = 500;
/** The max preview items in the manifest payload (shared schema: <=8). */
const WORKFLOW_NOTIFICATION_REPORTS_MAX_ITEMS = 8;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

// The notification payload and display summary come from the same module; the tracker only observes and persists lifecycle events.
export type BackgroundTaskSnapshot =
  | NonNullable<Awaited<ReturnType<NonNullable<ExecutionPort["getBackgroundTask"]>>>>
  | SubagentTaskSnapshot
  | WorkflowTaskSnapshot
  // A workflow run's snapshot keeps WorkflowTaskSnapshot's shape but widens output to unknown (the artifact is decided by the script's
  // top-level return value), so it is not a WorkflowTaskSnapshot subtype and must be listed as its own branch.
  | DynamicWorkflowRunSnapshot;

export function buildWorkflowTaskSummary(input: {
  lost?: boolean;
  status: "completed" | "failed" | "killed";
  runStatus?: WorkflowTerminalRunStatus;
  stopReason?: DynamicWorkflowRunStopReason | undefined;
  subject: string;
}): string {
  const prefix = `Workflow "${input.subject}"`;
  if (input.lost) return `${prefix} failed because its in-process state was lost.`;
  // One sentence must make "how it ended" clear: the model reads summary earlier than the XML fields. dwf's three terminal words win;
  // legacy `Workflow` carries no runStatus and falls back to the tracker's generic words.
  if (input.runStatus === "errored") return `${prefix} errored: the script failed.`;
  if (input.runStatus === "stopped" || input.status === "killed") {
    switch (input.stopReason) {
      case "user":
        return `${prefix} was stopped by the user.`;
      case "model":
        return `${prefix} was stopped by you (TaskStop).`;
      case "provider":
        return `${prefix} was stopped on a provider error.`;
      case "interrupted":
        return `${prefix} was stopped: the process that owned it exited.`;
      case "superseded":
        return `${prefix} was stopped and superseded by an amended run.`;
      default:
        return `${prefix} was stopped.`;
    }
  }
  return input.status === "completed" ? `${prefix} completed.` : `${prefix} failed.`;
}

type WorkflowTerminalRunStatus = "completed" | "errored" | "stopped";

/**
 * The three terminal facts on a dwf snapshot. Only the dwf branch carries
 * `runStatus` / `stopReason` / `failure` (the port contract `DynamicWorkflowRunSnapshot`); when an old port or
 * stub does not send them, fold to the tracker's generic words: `failed` -> errored, `cancelled` -> stopped (reason absent,
 * the caller backstops from the registry). Non-terminal returns undefined.
 */
export function workflowSnapshotTerminal(
  status: string,
  snapshot: BackgroundTaskSnapshot | undefined,
):
  | {
      runStatus: WorkflowTerminalRunStatus;
      stopReason?: DynamicWorkflowRunStopReason;
      failure?: DynamicWorkflowRunError;
    }
  | undefined {
  const record = snapshot === undefined ? undefined : (snapshot as Record<string, unknown>);
  const declared = record?.runStatus;
  const runStatus: WorkflowTerminalRunStatus | undefined =
    declared === "completed" || declared === "errored" || declared === "stopped"
      ? declared
      : status === "completed"
        ? "completed"
        : status === "failed"
          ? "errored"
          : status === "cancelled"
            ? "stopped"
            : undefined;
  if (runStatus === undefined) return undefined;
  const reason = record?.stopReason;
  const stopReason =
    runStatus === "stopped" &&
    (reason === "user" ||
      reason === "model" ||
      reason === "provider" ||
      reason === "interrupted" ||
      reason === "superseded")
      ? reason
      : undefined;
  const failure = isRecord(record?.failure)
    ? (record?.failure as unknown as DynamicWorkflowRunError)
    : undefined;
  return {
    runStatus,
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(failure === undefined ? {} : { failure }),
  };
}

export function workflowTaskSubject(
  toolCall: ExecutableToolCall,
  taskId: string,
  snapshot: BackgroundTaskSnapshot | undefined,
  output: Record<string, unknown> | undefined,
): string {
  const input = isRecord(toolCall.input) ? toolCall.input : {};
  return (
    stringField(input, "description") ??
    (snapshot && "description" in snapshot ? runtimeString(snapshot.description) : undefined) ??
    (snapshot && "name" in snapshot ? runtimeString(snapshot.name) : undefined) ??
    stringField(output, "name") ??
    stringField(input, "name") ??
    stringField(input, "scriptPath") ??
    taskId
  );
}

export function runtimeString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The field bounds in the manifest payload (`WorkflowNotificationMeta`). The emit side truncates in place - the payload travels with the turnHeader
 *  row over protocol + snapshot, and shared's `workflowNotificationMetaSchema` guards with the same set of `.max()`;
 *  over the bound, zod refuses the whole row at persistence. So truncation is a **pre-construction** discipline, not an optional cleanup. */
const WORKFLOW_NOTIFICATION_SUMMARY_MAX_CHARS = 500;
const WORKFLOW_NOTIFICATION_RESULT_MAX_CHARS = 4_000;
const WORKFLOW_NOTIFICATION_ERROR_MAX_CHARS = 2_000;

/**
 * The workflow originMeta (with manifest payload) of a workflow run's terminal notification. CreateWorkflow / ResumeWorkflowRun
 * are isomorphic entries, both minted here: title and summary share one source (`workflowTaskSubject`); the payload is carried only in a **terminal state with
 * the snapshot present** (non-terminal / lost has no snapshot -> the whole field absent, GUI falls back to the bare title row).
 */
export function buildWorkflowNotificationOriginMeta(
  toolCall: ExecutableToolCall,
  taskId: string,
  status: string,
  snapshot: BackgroundTaskSnapshot | undefined,
  output: Record<string, unknown> | undefined,
): BackgroundResultOriginMeta {
  const subject = workflowTaskSubject(toolCall, taskId, snapshot, output);
  const workflowNotification = buildWorkflowTerminalNotification(status, subject, snapshot);
  return {
    backgroundSource: "workflow",
    title: subject,
    workId: taskId,
    ...(workflowNotification ? { workflowNotification } : {}),
  };
}

/**
 * Snapshot-level facts -> the terminal discriminant branch's manifest payload.
 *
 * Minted only in the three terminal states (completed / failed / cancelled) with the snapshot present. `lost` (snapshot missing) and non-terminal
 * states all return `undefined` - an absent payload means the GUI falls back to the plain title row, rather than a lying empty shell. **usage/tokens are unknowable at emit
 * time** (they live only in the in-memory projection), so only durationMs is carried; tokens are left for the GUI to join by runId at render time.
 */
function buildWorkflowTerminalNotification(
  status: string,
  summary: string,
  snapshot: BackgroundTaskSnapshot | undefined,
): WorkflowNotificationMeta | undefined {
  const terminalStatus = workflowTerminalNotificationStatus(status);
  if (terminalStatus === undefined || snapshot === undefined) return undefined;

  const terminal = workflowSnapshotTerminal(status, snapshot);
  const meta: Extract<WorkflowNotificationMeta, { kind: "terminal" }> = {
    kind: "terminal",
    status: terminal?.runStatus ?? terminalStatus,
    ...(terminal?.stopReason === undefined ? {} : { stopReason: terminal.stopReason }),
    summary: summary.slice(0, WORKFLOW_NOTIFICATION_SUMMARY_MAX_CHARS),
  };

  // Artifact: the script's arbitrary top-level return value, uniformly serialized. Truncation is honest - `resultTruncated` present means the preview is partial,
  // the full set retrievable via run id / GetWorkflowRun. resultForm aligns with serializeWorkflowArtifact's fork:
  // string as-is (prose), everything else JSON.stringify (json).
  const outputValue = snapshot && "output" in snapshot ? snapshot.output : undefined;
  const serialized = serializeWorkflowArtifact(outputValue);
  if (serialized !== undefined) {
    if (serialized.length > WORKFLOW_NOTIFICATION_RESULT_MAX_CHARS) {
      meta.result = serialized.slice(0, WORKFLOW_NOTIFICATION_RESULT_MAX_CHARS);
      meta.resultTruncated = true;
    } else {
      meta.result = serialized;
    }
    meta.resultForm = typeof outputValue === "string" ? "prose" : "json";
  }

  const error = snapshot && "error" in snapshot ? runtimeString(snapshot.error) : undefined;
  if (error !== undefined) meta.error = error.slice(0, WORKFLOW_NOTIFICATION_ERROR_MAX_CHARS);

  // Incremental artifacts are carried in all three terminal states: a run that died on the 12th ask still finished 11 asks' work.
  const reports = buildWorkflowReportsManifestSection(
    workflowSnapshotReports(snapshot),
    workflowSnapshotReportCount(snapshot),
  );
  if (reports !== undefined) meta.reports = reports;

  // The chips payload of user-facing artifacts. This is the notification row chips'
  // **sole** data source: hydration cold-restore reads it back as-is per shared's zod; one missing key means the chips are gone
  // forever. Carried in all three terminal states, for the same reason as reports.
  const artifactsSection = buildWorkflowArtifactsManifestSection(
    workflowSnapshotArtifacts(snapshot),
  );
  if (artifactsSection !== undefined) {
    meta.artifacts = artifactsSection.artifacts;
    if (artifactsSection.artifactsTruncated) meta.artifactsTruncated = true;
  }

  const durationMs = workflowNotificationDurationMs(snapshot);
  if (durationMs !== undefined) meta.durationMs = durationMs;

  return meta;
}

/**
 * Tracker terminal status -> the manifest's three terminal literals (`failed` -> errored, `cancelled` -> stopped); non-terminal (running / lost, etc.) returns undefined (no
 * payload carried). When the snapshot carries its own `runStatus`, that wins (see workflowSnapshotTerminal).
 */
function workflowTerminalNotificationStatus(
  status: string,
): "completed" | "errored" | "stopped" | undefined {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "errored";
    case "cancelled":
      return "stopped";
    default:
      return undefined;
  }
}

/**
 * The wall-clock duration in the notification (the completion card's "time" cell, see
 * docs/dynamic-workflow/transcript-and-notifications.md「How long it took」）。
 *
 * two sources, take the **larger**:
 *   - this generation: `completedAt - startedAt`, the stretch this settling process itself witnessed;
 *   - the whole lineage's active duration: `activeDurationMs`, summed by the port from the journal (every generation of resumes +
 *     every predecessor along `resumedFrom`); absent means unreadable.
 *
 * Defect reason (2026-09-21): reporting only this generation would report a run that "ran four hours, revised once" as 12 seconds - revision and
 * resume each restart one in-process clock, and most of that generation is cache replay. Taking the larger instead of the lineage outright guards
 * "never under-report what this process saw with its own eyes": an old run's events predate this bookkeeping, and with the journal read side absent `activeDurationMs`
 * is absent and it falls back to this generation; a sound lineage value is always larger than this generation (it contains it).
 *
 * When neither source reads, the whole field is absent (the card shows `-`), never 0.
 */
function workflowNotificationDurationMs(snapshot: BackgroundTaskSnapshot): number | undefined {
  const startedAt =
    "startedAt" in snapshot && snapshot.startedAt instanceof Date
      ? snapshot.startedAt.getTime()
      : undefined;
  const completedAt =
    "completedAt" in snapshot && snapshot.completedAt instanceof Date
      ? snapshot.completedAt.getTime()
      : undefined;
  const ownLifeMs =
    startedAt === undefined || completedAt === undefined
      ? undefined
      : nonNegativeFinite(completedAt - startedAt);
  const lineageMs =
    "activeDurationMs" in snapshot ? nonNegativeFinite(snapshot.activeDurationMs) : undefined;
  if (ownLifeMs === undefined) return lineageMs;
  return lineageMs === undefined ? ownLifeMs : Math.max(ownLifeMs, lineageMs);
}

/** Only a non-negative finite number counts as a duration; everything else (NaN / Infinity / negative / non-number) reads as "cannot say". */
function nonNegativeFinite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * The dwf incremental artifacts on the snapshot. `BackgroundTaskSnapshot` is a union (bash / subagent / legacy
 * workflow / dwf, one branch each); only the dwf branch has `reports`, so narrow by `in` rather than assert.
 * The shape is defensively checked all the same: this path's input comes from the port implementation, and the snapshot is a cross-package contract.
 */
/**
 * The dwf script file on the snapshot (absolute path). Narrowed the same way as {@link workflowSnapshotReports}
 * (`in`, not assertion: `BackgroundTaskSnapshot` is a four-branch union, only the dwf branch has this key), and the shape gets
 * one more typeof pass - the snapshot is a cross-package contract, and an old port / stub may well not carry it.
 */
export function workflowSnapshotScriptPath(
  snapshot: BackgroundTaskSnapshot | undefined,
): string | undefined {
  if (snapshot === undefined || !("scriptPath" in snapshot)) return undefined;
  return typeof snapshot.scriptPath === "string" && snapshot.scriptPath.length > 0
    ? snapshot.scriptPath
    : undefined;
}

export function workflowSnapshotReports(
  snapshot: BackgroundTaskSnapshot | undefined,
): readonly unknown[] | undefined {
  if (snapshot === undefined || !("reports" in snapshot)) return undefined;
  return Array.isArray(snapshot.reports) ? snapshot.reports : undefined;
}

/** The report true total on the snapshot (`reports` carries only the first 256); absent means an old snapshot, and the read side falls back to the item count. */
export function workflowSnapshotReportCount(
  snapshot: BackgroundTaskSnapshot | undefined,
): number | undefined {
  if (snapshot === undefined || !("reportCount" in snapshot)) return undefined;
  return typeof snapshot.reportCount === "number" ? snapshot.reportCount : undefined;
}

/**
 * The dwf **user-facing artifacts** on the snapshot (outputs published via `artifact.*`, not the `output` return value). Narrowed
 * the same way as {@link workflowSnapshotReports} (`in`, not assertion: `BackgroundTaskSnapshot` is a four-branch
 * union, only the dwf branch has this key), and the shape gets one defensive parse pass - the snapshot is a cross-package contract.
 */
export function workflowSnapshotArtifacts(
  snapshot: BackgroundTaskSnapshot | undefined,
): ReturnType<typeof toPublishedArtifactSummaries> {
  if (snapshot === undefined || !("artifacts" in snapshot)) return undefined;
  return toPublishedArtifactSummaries(snapshot.artifacts);
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  return runtimeString(record?.[key]);
}
