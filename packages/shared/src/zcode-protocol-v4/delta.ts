import { mcpAppInstanceSchema } from "../mcp-apps/instance.js";
// ConversationDelta: snapshot deltas and the plugin UI's live-only notifications, with a closed operation set (10-protocol-spec section 4.5).
// There is no row.inserted (mid insertion), no row.moved, and no field-level JSON patch:
// for any structural change this model cannot express, the server always sends a snapshot resync, deliberately shrinking the client error surface.
//
// The only exception is the last two `workflowRun.*`: `workflowRuns` is a high-frequency state key, and key-level whole replacement would make
// every engine event resend the whole table (O(N) bytes/event, O(N^2)/run). They open a delta slot **only** for this one key
// by (runId, siteId, ordinal), with the semantics still "whole replacement within the key, just descended two levels":
// the header key is replaced whole and an entry is replaced whole, with no field-level deep merge at all. The rules are in workflow-runs-delta.ts.
import { z } from "zod";
import { streamablePathSchema } from "./core.js";
import { conversationRowSchema } from "./rows.js";
import { sharedContextImportStateSchema } from "./shared-context-import.js";
import {
  backgroundWorkSummarySchema,
  activitySummaryDismissedSchema,
  commandStateSummarySchema,
  goalStateSchema,
  inputRoutingSchema,
  pendingInteractionSchema,
  planStateSchema,
  queueStateSchema,
  runtimeInitializationSchema,
  sessionActionAvailabilitySchema,
  sessionConfigStateSchema,
  sessionControlSchema,
  sessionMetaStateSchema,
  sessionModelTransitionSchema,
  sessionUsageStateSchema,
  subagentProjectionStateSchema,
  workspaceHookAdmissionStateSchema,
  workspaceMcpAdmissionStateSchema,
} from "./snapshot.js";
import {
  WORKFLOW_RUNS_LIMITS,
  workflowRunActorSchema,
  workflowRunNodeSchema,
  workflowRunSchema,
  workflowRunsStateSchema,
} from "./workflow-runs.js";

// StatePatch: key-level whole replacement (Object.assign), with a closed key set. Never a deep merge inside a key.
export const statePatchSchema = z.object({
  runtimeInitialization: runtimeInitializationSchema.optional(),
  revision: z.number().optional(),
  control: sessionControlSchema.optional(),
  sharedContextImport: sharedContextImportStateSchema.optional(),
  availability: sessionActionAvailabilitySchema.optional(),
  inputRouting: inputRoutingSchema.optional(),
  meta: sessionMetaStateSchema.optional(),
  config: sessionConfigStateSchema.optional(),
  modelTransition: sessionModelTransitionSchema.nullable().optional(),
  usage: sessionUsageStateSchema.optional(),
  queue: queueStateSchema.optional(),
  pendingInteractions: z.array(pendingInteractionSchema).optional(),
  pendingCommands: z.array(commandStateSummarySchema).optional(),
  backgroundWorks: z.array(backgroundWorkSummarySchema).optional(),
  activitySummaryDismissed: activitySummaryDismissedSchema.optional(),
  completedActivityCount: z.number().int().nonnegative().nullable().optional(),
  subagents: subagentProjectionStateSchema.optional(),
  // The live run state of a workflow run. The container itself is not strict, so an old desktop receiving this new key just **strips one key**
  // and keeps all the other keys of the patch: exactly why it needs no version skew defense.
  workflowRuns: workflowRunsStateSchema.optional(),
  goal: goalStateSchema.nullable().optional(),
  plan: planStateSchema.nullable().optional(),
  // Soft gate: null = pending cleared (the hint bar disappears); object = a pending review state update.
  workspaceHookAdmission: workspaceHookAdmissionStateSchema.nullable().optional(),
  workspaceMcpAdmission: workspaceMcpAdmissionStateSchema.nullable().optional(),
});
export type StatePatch = z.infer<typeof statePatchSchema>;

export const pluginUiResourceSubscriberSchema = z
  .object({
    scopeId: z.string(),
    generation: z.number().int().nonnegative(),
    instance: mcpAppInstanceSchema,
  })
  .strict();

/**
 * The **header** of a run = `workflowRunSchema` minus the actors / nodes tables that are synced incrementally per instance.
 *
 * Derived with `.omit` rather than hand-copying a field table: the permanent subscription failure on 2026-09-04 was the consequence of "writing the run vocabulary once in two places".
 * Small sets (reports / artifacts / phases / pendingQuestions...) stay in the header and are replaced whole by key:
 * their upper bounds are a few dozen entries, and opening another delta syntax for them would only add one more thing that can be written wrong.
 */
export const workflowRunHeaderSchema = workflowRunSchema.omit({ actors: true, nodes: true });
export type WorkflowRunHeader = z.infer<typeof workflowRunHeaderSchema>;

/** A partial update of the header: keys that are present are replaced whole, keys that are absent stay untouched (never a deep merge). */
export const workflowRunHeaderPatchSchema = workflowRunHeaderSchema.partial();
export type WorkflowRunHeaderPatch = z.infer<typeof workflowRunHeaderPatchSchema>;

/** Header keys that become **absent**. "Zero entries => key absent" is the protocol convention for keys such as reports / pendingQuestions, so a delta must be able to say it. */
export const workflowRunHeaderKeySchema = workflowRunHeaderSchema.keyof();
export type WorkflowRunHeaderKey = z.infer<typeof workflowRunHeaderKeySchema>;

/**
 * The **identity** of an evicted entry (the dedupe key shared by the two tables). `.pick` from the actor schema rather than hand-writing
 * two fields: the bounds of these two fields should have only one definition, for the same reason as the `.omit` of `workflowRunHeaderSchema`, word for word.
 *
 * Deliberately **identity only**: all an eviction needs to say is "this one left", and carrying the entry itself would only make the consumer think this is a
 * upsert。
 */
export const workflowRunEntryRefSchema = workflowRunActorSchema.pick({
  siteId: true,
  ordinal: true,
});
export type WorkflowRunEntryRef = z.infer<typeof workflowRunEntryRefSchema>;

export const conversationDeltaSchema = z.discriminatedUnion("op", [
  // Appended to the tail (99%).
  z.object({ op: z.literal("row.appended"), row: conversationRowSchema }),
  // Whole row replacement by rowId (state machine transition).
  z.object({ op: z.literal("row.upserted"), row: conversationRowSchema }),
  // Deletes that row and everything after it (edit/retry branch). Applies to all rows with rowId >= fromRowId in the client's loaded set.
  z.object({ op: z.literal("row.removed"), fromRowId: z.number() }),
  // Streaming text append. Allowed only on rows in a streaming state (guaranteed by the server, and the client may assert it).
  z.object({
    op: z.literal("row.delta"),
    rowId: z.number(),
    path: streamablePathSchema,
    append: z.string(),
  }),
  z.object({ op: z.literal("state.updated"), patch: statePatchSchema }),
  // MCP resource notifications subscribed by plugin UI. live-only: does not change the snapshot (apply is a no-op) and does not enter cold recovery;
  // the renderer dispatches to the corresponding sandbox instance by subscribers.
  z.object({
    op: z.literal("pluginUi.resourceUpdated"),
    pluginId: z.string(),
    serverName: z.string(),
    uri: z.string(),
    subscribers: z.array(pluginUiResourceSubscriberSchema),
  }),
  z.object({
    op: z.literal("pluginUi.resourceListChanged"),
    pluginId: z.string(),
    serverName: z.string(),
    subscribers: z.array(pluginUiResourceSubscriberSchema),
  }),
  z.object({
    op: z.literal("pluginUi.instanceClosed"),
    pluginId: z.string(),
    serverName: z.string(),
    subscribers: z.array(pluginUiResourceSubscriberSchema),
  }),
  // The "instance mailbox" of App-Provided Tools: a model-initiated page tool call, delivered live-only to the unique instance (subscribers has exactly one item);
  // after the render side claims it the page runs tools/call, and the result is returned via mcp/uiResolveAppToolCall. Does not change the snapshot and does not enter cold recovery.
  z.object({
    op: z.literal("pluginUi.appToolCall"),
    activity: z.boolean().optional(),
    cancelled: z.boolean().optional(),
    pluginId: z.string(),
    serverName: z.string(),
    subscribers: z.array(pluginUiResourceSubscriberSchema),
    callId: z.string(),
    toolName: z.string(),
    arguments: z.record(z.string(), z.unknown()),
  }),
  /**
   * A key-level delta of one dwf run. `revision` is the `workflowRuns.revision` **after this change** (an absolute value);
   * one engine event produces at most one such op (node phase, derived actor state, usage and watermark land together, atomically).
   *
   * The six payloads each have their own semantics: `run` replaces whole by key, `cleared` says which keys became absent,
   * `removedActors` / `removedNodes` delete entries by (siteId, ordinal), and `actors` / `nodes` upsert whole entries by the same key.
   * The bounds of the four tables are the same as the state key: a delta must not be able to assemble an illegal state.
   *
   * **The application order is header -> delete -> upsert**, written here and also in the field order: when the same key is deleted and then added within one op
   * (a run that overflowed has its table cleared and reopened at resume, or an entry is evicted and then comes back), it must land at the end of the table, to match the result of applying
   * two ops in sequence.
   */
  z.object({
    op: z.literal("workflowRun.updated"),
    runId: workflowRunSchema.shape.runId,
    revision: workflowRunsStateSchema.shape.revision,
    run: workflowRunHeaderPatchSchema.optional(),
    cleared: z
      .array(workflowRunHeaderKeySchema)
      .max(workflowRunHeaderKeySchema.options.length)
      .optional(),
    removedActors: z
      .array(workflowRunEntryRefSchema)
      .max(WORKFLOW_RUNS_LIMITS.maxActors)
      .optional(),
    removedNodes: z.array(workflowRunEntryRefSchema).max(WORKFLOW_RUNS_LIMITS.maxNodes).optional(),
    actors: z.array(workflowRunActorSchema).max(WORKFLOW_RUNS_LIMITS.maxActors).optional(),
    nodes: z.array(workflowRunNodeSchema).max(WORKFLOW_RUNS_LIMITS.maxNodes).optional(),
  }),
  /** This run was evicted by the producer (only the producer evicts, and it must say so: the client never applies bounds on its own). */
  z.object({
    op: z.literal("workflowRun.removed"),
    runId: workflowRunSchema.shape.runId,
    revision: workflowRunsStateSchema.shape.revision,
  }),
]);
export type ConversationDelta = z.infer<typeof conversationDeltaSchema>;
export type PluginUiResourceDelta = Extract<
  ConversationDelta,
  { op: "pluginUi.resourceUpdated" | "pluginUi.resourceListChanged" }
>;
export type PluginUiAppToolCallDelta = Extract<ConversationDelta, { op: "pluginUi.appToolCall" }>;
/** All live-only deltas delivered per sandbox instance. */
export type PluginUiInstanceDelta =
  | Extract<ConversationDelta, { op: "pluginUi.instanceClosed" }>
  | PluginUiResourceDelta
  | PluginUiAppToolCallDelta;
export type WorkflowRunUpdatedDelta = Extract<ConversationDelta, { op: "workflowRun.updated" }>;
export type WorkflowRunRemovedDelta = Extract<ConversationDelta, { op: "workflowRun.removed" }>;
