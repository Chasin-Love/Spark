// ============================================================
// The protocol vocabulary of the workspace transcript
// ============================================================
// The `files.*` / `git.*` / `world.run` calls of a run are replayed on the side panel as tool cards.
// The authority is the `dwf_node` rows of the journal (`kind in {world-read, world-run}`): `input_json`
// (migration 0030) gives the op and arguments, and `result_json` gives the body.
//
// Two v4 queries, following the split of user-facing artifacts (1 / 3):
//   Workspace  a light row list (op / args / status / summary / time), **without body**;
//              re-queried when `lastEventSequence` of the live projection rises
//   NodeResult the body of one node, bounded in shape-preserving fashion by maxBytes; fetched only on expand, cached per tab
//
// Layering: the body never enters the list; the "how large / exit code / how many" on the list are computed by the storage layer inside the database with SQLite's JSON functions.
// Same family as workflowRunEvents: read-only, stateless, safe to resend on timeout, and deliberately not a v4 command,
// carrying no atSeq / atLogEpoch (what is read is the journal, so there is no staleness to guard against). A new method is naturally skew-safe.

import { z } from "zod";
import { v4ColdResumeWorkspaceSchema } from "./core.js";

/** The display upper bounds of the workspace transcript. The numbers are the contract. */
export const WORKFLOW_WORKSPACE_LIMITS = {
  /** The maximum number of rows in one list; beyond it the gateway truncates the tail and sets `truncated`. */
  maxNodes: 2000,
  /** The length of the `op` name (`git-changed-files` is the longest). */
  maxOpLength: 32,
  /** The number of arguments (<= 8 after engine-side truncation; the untruncated original is <= 3 by the facade signature). */
  maxArgs: 16,
  /** The display length of failure info; anything longer has its tail cut by the host. */
  maxErrorMessageLength: 2000,
  /** The maximum bytes read back for a body at once (truncating rather than rejecting: this is an audit surface, not the script's data-fetching surface). */
  resultMaxBytes: 32 * 1024,
} as const;

export const workflowRunWorkspaceNodeKindSchema = z.enum(["world-read", "world-run"]);
export type WorkflowRunWorkspaceNodeKind = z.infer<typeof workflowRunWorkspaceNodeKindSchema>;

/** The status of a journal row (the on-wire mirror of `NodeRecordStatus`). */
export const workflowRunWorkspaceNodeStatusSchema = z.enum(["running", "completed", "failed"]);
export type WorkflowRunWorkspaceNodeStatus = z.infer<typeof workflowRunWorkspaceNodeStatusSchema>;

/** Structured failure: the code + message of the journal `error_json` (other fields do not leave the protocol). */
export const workflowRunWorkspaceNodeErrorSchema = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().max(WORKFLOW_WORKSPACE_LIMITS.maxErrorMessageLength),
  })
  .strict();
export type WorkflowRunWorkspaceNodeError = z.infer<typeof workflowRunWorkspaceNodeErrorSchema>;

/**
 * The summary of one row on the list: a few numbers that can be reported without parsing the body. Which are present depends on the op: an array body (glob / grep /
 * changedFiles) has `resultCount`, `world.run` has `exitCode` and the byte counts of the two output streams, and a string body
 * has only `resultBytes`.
 */
export const workflowRunWorkspaceNodeSummarySchema = z
  .object({
    resultBytes: z.number().int().nonnegative(),
    resultCount: z.number().int().nonnegative().optional(),
    exitCode: z.number().int().optional(),
    stdoutBytes: z.number().int().nonnegative().optional(),
    stderrBytes: z.number().int().nonnegative().optional(),
  })
  .strict();
export type WorkflowRunWorkspaceNodeSummary = z.infer<typeof workflowRunWorkspaceNodeSummarySchema>;

/**
 * One row of the workspace transcript. `op` / `args` come from `input_json`, and for historical rows from before the upgrade both are absent
 * (the UI falls back to the step label on the static graph); `inputTruncated` means args is an item-by-item string preview rather than the original value.
 */
export const workflowRunWorkspaceNodeSchema = z
  .object({
    siteId: z.string().min(1).max(64),
    ordinal: z.number().int().nonnegative(),
    kind: workflowRunWorkspaceNodeKindSchema,
    op: z.string().min(1).max(WORKFLOW_WORKSPACE_LIMITS.maxOpLength).optional(),
    args: z.array(z.unknown()).max(WORKFLOW_WORKSPACE_LIMITS.maxArgs).optional(),
    inputTruncated: z.literal(true).optional(),
    status: workflowRunWorkspaceNodeStatusSchema,
    error: workflowRunWorkspaceNodeErrorSchema.optional(),
    summary: workflowRunWorkspaceNodeSummarySchema.optional(),
    /** The creation / latest update time of the journal row (epoch milliseconds); the difference between the two is the duration of this step. */
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();
export type WorkflowRunWorkspaceNode = z.infer<typeof workflowRunWorkspaceNodeSchema>;

// v4 query 1: workflowRunWorkspace (light row list)
export const v4ConversationWorkflowRunWorkspaceParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    runId: z.string().min(1),
  })
  .strict();
export type V4ConversationWorkflowRunWorkspaceParams = z.infer<
  typeof v4ConversationWorkflowRunWorkspaceParamsSchema
>;

export const v4ConversationWorkflowRunWorkspaceResultSchema = z
  .object({
    /** In the order written to the database (journal row id ascending = engine admission order). */
    nodes: z.array(workflowRunWorkspaceNodeSchema).max(WORKFLOW_WORKSPACE_LIMITS.maxNodes),
    /** The list exceeded maxNodes and its tail was truncated. */
    truncated: z.boolean().optional(),
  })
  .strict();
export type V4ConversationWorkflowRunWorkspaceResult = z.infer<
  typeof v4ConversationWorkflowRunWorkspaceResultSchema
>;

// v4 query 2: workflowRunNodeResult (the body of one node)
// Authorization is on the CLI side (port implementation): sessionId must be the run's parentSessionId, otherwise it gets the same answer as "no such node".
// The body is bounded **shape-preserving** by maxBytes: strings are cut at the tail, arrays lose the tail, and a run's stdout / stderr
// are each cut at the tail: a card wants "what ran, and what the first few hundred lines were", not the all-or-nothing of a script.
export const v4ConversationWorkflowRunNodeResultParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    siteId: z.string().min(1).max(64),
    ordinal: z.number().int().nonnegative(),
    /** The default and the upper limit are both resultMaxBytes; clamped by the gateway. */
    maxBytes: z.number().int().positive().max(WORKFLOW_WORKSPACE_LIMITS.resultMaxBytes).optional(),
  })
  .strict();
export type V4ConversationWorkflowRunNodeResultParams = z.infer<
  typeof v4ConversationWorkflowRunNodeResultParamsSchema
>;

export const v4ConversationWorkflowRunNodeResultResultSchema = z
  .object({
    status: workflowRunWorkspaceNodeStatusSchema,
    /** The body after bounding; absent for running rows and failed rows. */
    result: z.unknown().optional(),
    error: workflowRunWorkspaceNodeErrorSchema.optional(),
    truncated: z.boolean(),
    /** The serialized byte count before truncation. */
    totalBytes: z.number().int().nonnegative(),
  })
  .strict();
export type V4ConversationWorkflowRunNodeResultResult = z.infer<
  typeof v4ConversationWorkflowRunNodeResultResultSchema
>;
