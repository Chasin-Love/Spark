// ============================================================
// Dynamic Workflow Run Port: the read-face types of the workspace transcript
// ============================================================
// docs/dynamic-workflow/transcript-and-notifications.md. The same split reason as the situation section
// (dynamic-workflow-run-roster.port.ts) and retune (dynamic-workflow-run-retune.port.ts): dynamic-workflow-run.port.ts
// had hit the oxlint max-lines cap (400 lines), and these six types form their own group (the manifest rows and bodies
// of one `files.*` / `git.*` / `world.run` call). The public face is unchanged - the main file re-exports them in place,
// and the `@spark/contracts` import paths do not move a character.

// The structured-failure shape stays on the main file (two fields of this group reference it), so a type is imported back here:
// pure type, no runtime edge, and each file describes only its own group.
import type { DynamicWorkflowRunError } from "./dynamic-workflow-run.port.js";

/** The kinds of workspace nodes: the two world values of journal `dwf_node.kind`. */
export type DynamicWorkflowRunWorkspaceNodeKind = "world-read" | "world-run";

/** The status of the node row, = journal `NodeRecordStatus` (deliberately re-declared here, for the same reason as lifecycle status). */
export type DynamicWorkflowRunWorkspaceNodeStatus = "running" | "completed" | "failed";

/**
 * The **summary** of one manifest row: the numbers reportable without deserializing the body. Computed by the storage layer with SQLite JSON functions inside
 * the query (`resultBytes` / `resultCount` / `exitCode` / `stdoutBytes` / `stderrBytes`),
 * and passed through verbatim by the port. Which fields are present depends on op: array bodies (glob / grep / changedFiles) have `resultCount`,
 * `world.run` has exitCode and the byte counts of both output streams, and a string body has only `resultBytes`.
 */
export interface DynamicWorkflowRunWorkspaceNodeSummary {
  /** The UTF-8 byte count of the serialized body. */
  resultBytes: number;
  resultCount?: number;
  exitCode?: number;
  stdoutBytes?: number;
  stderrBytes?: number;
}

/**
 * One row of the workspace transcript: one `files.*` / `git.*` / `world.run` call, **without the body**.
 *
 * `op` / `args` come from the `input_json` added by migration 0030 (written at admission, <= 4 KB); historical rows from before the upgrade
 * lack both, and the UI falls back to the step label on the static graph. `inputTruncated` means args are per-item string previews, not the original values.
 */
export interface DynamicWorkflowRunWorkspaceNode {
  siteId: string;
  ordinal: number;
  kind: DynamicWorkflowRunWorkspaceNodeKind;
  op?: string;
  args?: readonly unknown[];
  inputTruncated?: true;
  status: DynamicWorkflowRunWorkspaceNodeStatus;
  /** The structured failure of a failed row (code + message of journal `error_json`; the other fields stay inside the port). */
  error?: DynamicWorkflowRunError;
  /** Present only on successfully settled rows. */
  summary?: DynamicWorkflowRunWorkspaceNodeSummary;
  /** The creation / last-update moments of the journal row (epoch ms); their difference is the step duration. */
  createdAt: number;
  updatedAt: number;
}

/** The paging bag of {@link import("./dynamic-workflow-run.port.js").DynamicWorkflowRunPort.readWorkspaceNodeResult}: the byte ceiling of the body. */
export interface DynamicWorkflowRunWorkspaceNodeResultQuery {
  /** Required; the port **bounds** the body by it (truncates rather than refuses - this is an audit face, not the script data face). */
  maxBytes: number;
}

/**
 * The body of one workspace node: the `result`, bounded by shape.
 *
 * Truncation is **shape-preserving**: strings cut at the tail, arrays drop the tail, `world.run` stdout / stderr each cut at the tail,
 * `truncated` says truncation happened, and `totalBytes` is the byte count before truncation. A running row has no body; a failed row
 * has only `error`.
 */
export interface DynamicWorkflowRunWorkspaceNodeResult {
  status: DynamicWorkflowRunWorkspaceNodeStatus;
  result?: unknown;
  error?: DynamicWorkflowRunError;
  truncated: boolean;
  totalBytes: number;
}
