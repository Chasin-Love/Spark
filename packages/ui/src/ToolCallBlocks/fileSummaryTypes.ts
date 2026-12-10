import type { PluginUiToolBinding } from "@/plugin-ui/contract.js";
import type { ComponentType, ReactNode } from "react";
import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import type { CodePreviewSettings } from "@/lib/codePreviewSettings.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { countPatchFileDiffs } from "@/lib/patchDiffPreview.js";
import type { TaskChatToolCallTreeNode } from "@/lib/toolCallTree.js";
import type { ToolDisplayModel } from "@/lib/toolDisplay.js";
import type { Theme } from "@/useTheme.js";
import type { OpenPlanDetailSideTabRequest } from "@/lib/workspaceSidePane.js";
// Bugfix: this was previously written as an inline dynamic import in type position (parenthesized module name after typeof).
// TS erases it at compile time, but the share closure guard's (shareBuildBoundary.test) dynamic import regex
// does not distinguish type/value from comments; treating it as a value import pulled the whole ToolCallBlocks.tsx barrel (including the plugin-ui
// barrel -> services/provider) into the web-share closure by mistake. A top-level import type likewise produces no runtime
// edge, and the guard skips it correctly. The literal form must not appear in comments either; the regex matches comment text too.
import type { ToolCallBlock } from "@/ToolCallBlocks.js";

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readStringField(
  value: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate;
    }
  }

  return undefined;
}

export function readUnifiedDiffField(value: unknown): string | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }

  return readStringField(value, ["unified_diff", "unifiedDiff", "patch", "diff"]);
}

export function normalizeSingleFilePatch(
  patch: string | undefined,
  fileLabel: string,
): string | undefined {
  if (!patch) {
    return undefined;
  }

  const trimmedPatch = patch.trim();
  if (!trimmedPatch) {
    return undefined;
  }

  if (countPatchFileDiffs(trimmedPatch) > 1) {
    // When a sub-agent edits the same file twice, the tool layer sometimes returns multiple diff segments concatenated in one field.
    // PatchDiff can only parse a single-file patch; rendering it directly throws and breaks "click the filename to view changes".
    // Here we discard multi-file patches first, letting the caller fall back to the single-file diff generated from old/newText (or a file content preview).
    return undefined;
  }

  if (/^---\s+/m.test(trimmedPatch) && /^\+\+\+\s+/m.test(trimmedPatch)) {
    return trimmedPatch;
  }

  if (trimmedPatch.startsWith("@@ ")) {
    const firstHeader = trimmedPatch.match(/^@@\s-(\d+)(?:,(\d+))?\s\+(\d+)(?:,(\d+))?\s@@/m);
    const deletedCount = Number(firstHeader?.[2] ?? firstHeader?.[1] ?? "1");
    const addedCount = Number(firstHeader?.[4] ?? firstHeader?.[3] ?? "1");

    // The unified_diff a tool returns often has only hunk fragments and no file header.
    // For the "new file" case, if we kept padding it into --- a/file, PatchDiff would parse it as an ordinary change,
    // and a large whole-file addition would more easily freeze the page. Here we detect a pure addition from the first hunk and pad with a /dev/null header.
    return [
      deletedCount === 0 && addedCount > 0 ? "--- /dev/null" : `--- a/${fileLabel}`,
      addedCount === 0 && deletedCount > 0 ? "+++ /dev/null" : `+++ b/${fileLabel}`,
      trimmedPatch,
    ].join("\n");
  }

  // Raw apply_patch content may also contain @@, but it is not a standard unified diff.
  // We must not force ---/+++ headers onto such content, or opening the file from the summary would feed a malformed patch into PatchDiff.
  return trimmedPatch;
}

export function readRawToolCallInput(raw: unknown): unknown {
  if (!isPlainRecord(raw)) {
    return null;
  }

  if ("rawInput" in raw && raw.rawInput !== undefined) {
    return raw.rawInput;
  }

  // The Spark protocol's permission/request payload puts tool arguments in input per the schema;
  // the legacy UI only read the compatible input field rawInput, and Write/Edit degraded to a whole JSON blob instead of a file diff.
  return "input" in raw ? raw.input : null;
}

export function readStructuredDiffBlock(
  value: unknown,
): { path?: string; oldText: string; newText: string } | null {
  if (!isPlainRecord(value) || value.type !== "diff" || typeof value.newText !== "string") {
    return null;
  }

  return {
    path: typeof value.path === "string" && value.path.trim() ? value.path : undefined,
    oldText:
      typeof value.oldText === "string"
        ? value.oldText
        : value.oldText == null
          ? ""
          : String(value.oldText),
    newText: value.newText,
  };
}

export function readRawToolCallChanges(raw: unknown) {
  if (!isPlainRecord(raw)) {
    return {
      directChanges: null,
      rawInputChanges: null,
      rawOutputChanges: null,
    };
  }

  const rawInputSource = readRawToolCallInput(raw);
  const rawInput = isPlainRecord(rawInputSource) ? rawInputSource : null;
  const rawOutput = isPlainRecord(raw.rawOutput) ? raw.rawOutput : null;

  return {
    directChanges: isPlainRecord(raw.changes) ? raw.changes : null,
    rawInputChanges: rawInput && isPlainRecord(rawInput.changes) ? rawInput.changes : null,
    rawOutputChanges: rawOutput && isPlainRecord(rawOutput.changes) ? rawOutput.changes : null,
  };
}

export interface RawToolCallFileSummary {
  path: string;
  actionLabel: "Created" | "Edited" | "Deleted";
  operationKind: EditOperationKind;
  fileName: string;
  filePath: string | null;
  fileIconSrc: string;
  changeStat?: { added: number; removed: number };
  patch?: string | null;
}

/**
 * All workflow run facts the chat-area tool card needs to render run state. The host computes them while joining the `workflowRuns` projection by `toolCallId`.
 *
 * Deliberately only these four fields: the card carries the **entry point and summary**; budget, event log, result and failure panels all belong to the details page.
 */
export interface WorkflowRunCardSummary {
  runId: string;
  /**
   * The id of the **CreateWorkflow row** that started this run (projection `run.toolCallId`). Requests to open the side-pane run view
   * must carry it - `WorkflowRunSidePane` uses this id to find the originating row in the row window (the causalityGraph and the script
   * source are both attached to that row). Filled only in the byRunId join table (the byToolCallId table's key is this value);
   * a resume row's own toolCallId is **not** this value (a resume row has no graph in its display).
   */
  toolCallId?: string;
  status: WorkflowRunState["status"];
  /** The reason for `stopped`; present only when the projection carries it. */
  stopReason?: WorkflowRunState["stopReason"];
  /** Number of settled (`phase === "settled"`) nodes, **including** those that hit the limit and never entered the table. */
  nodesSettled: number;
  /**
   * Number of scheduled (observed) nodes, **not** the whole-run total - a dynamic workflow's node count is decided by the script at runtime,
   * so no static total exists. Progress therefore reads "how many of the scheduled ones have settled", and never pretends to be a completion percentage.
   *
   * Both numbers come from `workflowRunStepCounts` (@spark/shared): `nodes` in-table + `usage.nodesUnlisted`
   * out-of-table. A run that hit the 1024 limit still reports its true step count here; what is missing is **per-step detail**, and the card and details page each carry a line
   * "showing details for n/m steps only" to say so.
   */
  nodesTotal: number;
  /**
   * Sub-agent count (projection `run.actors.length`). The count on the card only mentions phases and sub-agents.
   *
   * Still optional: both join-table builders always fill it, but the type does not require it - after cold replay landed,
   * the two journal-fallback merges were deleted and there is no second producer today; consumers stay tolerant of its absence and skip the count.
   */
  agents?: number;
  /**
   * This run in the live projection: the card builds its
   * timeline model (lights, pills, ink) from it. Absent when the journal fallback matched - then there is only a status word and the timeline renders static.
   */
  run?: WorkflowRunState;
  /**
   * Resumable (live projection `cancelled`, or a journal summary computed `resumable` per the CLI's resume gate).
   * The card footer's Resume renders only while this is present; the UI never derives it from status + failureCode on its own.
   */
  resumable?: true;
}

/**
 * Where a CreateWorkflow / AmendWorkflow row sits in the compile feedback loop. The host computes it in one pass over the row window in row order (`v4/workflowDraftJoin.ts`); the renderer is read-only.
 */
export interface WorkflowDraftPosition {
  /** Which draft: within the same lineage and round, the Nth submission since the last compile, starting at 1. */
  ordinal: number;
  /** Another row follows in the same lineage: the feedback row's empty-ring light fades from warning color to neutral. */
  superseded: boolean;
}

export interface ToolCallBlockRenderContext {
  nestedToolRenderer: ComponentType<Parameters<typeof ToolCallBlock>[0]>;
  isOfficeMode?: boolean;
  toolCallNode: TaskChatToolCallTreeNode;
  workspacePath: string;
  /**
   * Plugin UI: scope is the session scope the sandbox registration needs, onOpenSidePane is the "open in side pane" callback;
   * injected at the boundary by PluginUiSessionProvider. Absent means the host does not provide it; tools with ui:// resources fall back to a plain MCP card.
   */
  pluginUi?: PluginUiToolBinding;
  /**
   * App theme (store coupling removed): passed in by the host that builds the render context
   * (ToolCallBlock / PermissionDialog etc.) from upper-level state, so presentational components like
   * MessageResponse / EditInlineDiffContent can split light/dark.
   * When absent, presentational components fall back to "system".
   */
  theme?: Theme;
  /** Code preview settings (store coupling removed): same as above, passed in by the host and kept referentially stable. */
  codePreviewSettings?: CodePreviewSettings;
  displayModel: ToolDisplayModel;
  viewerSource: CodeViewerSource | null;
  rawFileSummaries: RawToolCallFileSummary[];
  isRunning: boolean;
  /** Permission preview not yet executed; show no output and no empty-output placeholder. */
  isPermissionPreview?: boolean;
  statusLabel: string;
  sourceLabel?: string;
  errorText?: string;
  childToolList: ReactNode;
  showIcon?: boolean;
  /** CUA Group children explicitly enlarge the App Icon; standalone CUA keeps the default size. */
  cuaAppIconClassName?: "size-4" | "size-5";
  kindLabelOverride?: ReactNode;
  showTodoToolCalls?: boolean;
  disableSummaryContentAnimation?: boolean;
  /** A Changes child may mount after the diff already exists; the very first number also needs the enter animation. */
  animateDiffCountOnMount?: boolean;
  canToggle?: boolean;
  forceOpen?: boolean;
  /**
   * Read-only observation entry for a v4 subagent child session. The Agent renderer turns the summary row into
   * an action that opens the right-side tab directly; non-Agent tools ignore it.
   */
  agentSummaryAction?: {
    onActivate: () => void;
    testId?: string;
  };
  /** The runtime-authoritative type projected from the v4 paired subagentRow; preferred while streaming input is incomplete. */
  authoritativeAgentType?: string;
  /** ExitPlanMode plan card: the session host binds parent/session scope, then opens the Side Pane. */
  onOpenPlanDetail?: (request: Omit<OpenPlanDetailSideTabRequest, "parentSessionId">) => void;
  /**
   * CreateWorkflow run-details entry.
   *
   * The card only emits a display name - `toolCallId`, `runId` and session identity are all bound by the host. **Its mere presence is the gate**:
   * the host injects it only when this tool call truly has an openable run (run identity comes from the `workflowRuns` projection;
   * see the comment on `workflowRunSchema.toolCallId`: it is "the join key from tool card to details page").
   * Deliberately does not read `backgroundTaskId` from tool output: a v4 row's `output.text` holds only
   * the `response` prose picked out by `formatCreateWorkflowModelContent`; structured fields are not on the row.
   */
  onOpenWorkflowRun?: (request: { workflowName?: string; phaseId?: string }) => void;
  /**
   * The card footer's Resume: the same v4 `resumeWorkflowRun {workId}` command
   * as the details page, with runId and session bound by the host. Absent means the button does not render.
   */
  onResumeWorkflowRun?: (request: { workflowName?: string }) => void;
  /**
   * Clicking a sub-agent pill opens its transcript directly: the card hands over the slot identity (run, site, ordinal, runtime name, session id if any;
   * a pill that has not started can also open, landing on a placeholder tab); session and workspace identity are bound by the host. Absent means the pill is not clickable.
   */
  onOpenWorkflowActor?: (request: {
    runId: string;
    actorSessionId?: string;
    siteId: string;
    ordinal: number;
    actorName?: string;
  }) => void;
  /**
   * Script pill -> script transcript tab: the card hands over only
   * this stop's phase id (the landing point) and display name; run, originating row and session identity are bound by the host (same as `onOpenWorkflowRun`).
   * Absent means the script pill is not clickable.
   */
  onOpenWorkflowWorkspace?: (request: { phaseId: string; workflowName?: string }) => void;
  /**
   * Artifact pill under the timeline -> artifact tab:
   * the card hands over only the artifact id; run and session identity are bound by the host. Absent means the pill is disabled.
   */
  onOpenWorkflowArtifact?: (artifactId: string) => void;
  /**
   * The workflow run summary this tool call has joined to; when present the card enters run state (compact clickable card).
   *
   * The card does not dig through the `workflowRuns` projection itself: the join (by `toolCallId`) and the counts are computed once on the host side
   * (`workflowRunCardJoin.ts`); the renderer is read-only. `nodesTotal` is the count of **scheduled** (observed) nodes -
   * a dynamic workflow has no static total, so progress reads "how many of the scheduled ones have settled", not a whole-run percentage.
   */
  workflowRun?: WorkflowRunCardSummary;
  /**
   * This tool call's draft position; when absent (the host has no row window, e.g. a read-only share) the card is unnumbered and the light stays warning-colored.
   * Like `workflowRun`, it is not passed through to child tool cards: position is joined by toolCallId, and giving it to another row would give it someone else's draft number.
   */
  workflowDraft?: WorkflowDraftPosition;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenBrowserUrl?: (url: string) => void;
  /** Scheduled-task tool card jumps to the management page; when automationId exists it opens the details directly. */
  onOpenAutomationsMain?: (automationId?: string) => void;
  onLoadFullToolCallFields?: (toolId: string) => Promise<boolean | void> | boolean | void;
}

export interface EditKindSource {
  toolName?: string | null;
  kind?: string | null;
  title?: string | null;
  input?: unknown;
  output?: unknown;
  raw?: unknown;
}

export type EditOperationKind = "write" | "edit" | "update" | "delete";
export type EditKindLabelId =
  | "chat.toolCall.edit.wrote"
  | "chat.toolCall.edit.deleted"
  | "chat.toolCall.edit.edited"
  | "chat.toolCall.edit.writing"
  | "chat.toolCall.edit.updating"
  | "chat.toolCall.edit.deleting"
  | "chat.toolCall.edit.editing"
  | "chat.toolCall.kind.write"
  | "chat.toolCall.kind.delete"
  | "chat.toolCall.kind.edit";
