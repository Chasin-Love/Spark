// sessions-index topic: the live data source of the list; conflated latest state, never overflows.
import { z } from "zod";
import { timestampSchema } from "./core.js";
import { sessionWorkflowActivitySchema } from "./sessions-index-workflow-activity.js";
import {
  goalStateSchema,
  interactionAutoResolutionSchema,
  sessionMetaStateSchema,
  sessionPhaseSchema,
} from "./snapshot.js";

export const sessionPendingInteractionSummarySchema = z.object({
  interactionId: z.string(),
  kind: z.enum(["permission", "userInput"]),
  // Only a lightweight tool identity is sent down, by which the sidebar tells AskUserQuestion from other blocking confirmations; it carries no question or answer.
  toolName: z.string().optional(),
  autoResolution: interactionAutoResolutionSchema.optional(),
});
export type SessionPendingInteractionSummary = z.infer<
  typeof sessionPendingInteractionSummarySchema
>;

export const pendingInteractionSummarySchema = z.object({
  permissionCount: z.number().int().nonnegative(),
  userInputCount: z.number().int().nonnegative(),
});
export type PendingInteractionSummary = z.infer<typeof pendingInteractionSummarySchema>;

export const sessionSummarySchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  // The fork tree.
  parentSessionId: z.string().optional(),
  title: z.string(),
  // custom = explicitly renamed by the user; neither default nor generated is a manual title in product semantics.
  // optional is for compatibility with old sessions-index frames / old persisted summaries.
  titleSource: sessionMetaStateSchema.shape.titleSource.optional(),
  lastOutcome: z.enum(["completed", "error", "interrupted"]).optional(),
  phase: sessionPhaseSchema,
  sessionEnded: z.boolean(),
  // For the list's small dot (a boolean is kept here, to avoid subscribing the sidebar to the whole backgroundWorks).
  hasBackgroundWork: z.boolean(),
  // A standalone compact does not change phase; close protection needs to read the current active work, and a missing field in an old frame is treated as false.
  hasCompactWork: z.boolean().optional(),
  // The sidebar workflow run row: a bounded run summary,
  // holding only the fields needed to draw the mini track; absent when the session has no run. optional is compatible with old frames / old CLIs.
  workflowActivity: sessionWorkflowActivitySchema.optional(),
  pendingInteraction: sessionPendingInteractionSummarySchema.optional(),
  // The sidebar needs only kind/count, and sensitive payloads such as questions, commands or answers are not sent down.
  // optional is compatible with old sessions-index frames / stored summaries.
  pendingInteractionSummary: pendingInteractionSummarySchema.optional(),
  goalStatus: goalStateSchema.shape.status.optional(),
  // Unread derivation: the client records lastSeenActivityAt locally and compares (not seq, since the epoch resets).
  lastActivityAt: timestampSchema,
  // <= 120 characters.
  lastAssistantPreview: z.string().optional(),
  createdAt: timestampSchema,
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;

export const sessionsIndexSnapshotSchema = z.object({
  protocolVersion: z.literal(1),
  workspaceId: z.string(),
  // The host-level list log generation (unrelated to each session's logEpoch).
  logEpoch: z.string(),
  // Unordered; ordering is client display logic.
  sessions: z.array(sessionSummarySchema),
});
export type SessionsIndexSnapshot = z.infer<typeof sessionsIndexSnapshotSchema>;

export const sessionsIndexDeltaSchema = z.discriminatedUnion("op", [
  // conflation key = sessionId。
  z.object({ op: z.literal("session.upserted"), session: sessionSummarySchema }),
  z.object({ op: z.literal("session.removed"), sessionId: z.string() }),
]);
export type SessionsIndexDelta = z.infer<typeof sessionsIndexDeltaSchema>;

/** A snapshot's absence is not deletion; queries persisted facts by explicit ID, and does not create or restore a running instance. */
export const sessionsIndexReconcileParamsSchema = z
  .object({
    workspaceId: z.string().min(1),
    sessionIds: z.array(z.string().min(1)).max(256),
  })
  .strict();
export type SessionsIndexReconcileParams = z.infer<typeof sessionsIndexReconcileParamsSchema>;
export const sessionsIndexReconcileResultSchema = z
  .object({
    sessions: z
      .array(
        z.discriminatedUnion("exists", [
          z
            .object({ sessionId: z.string(), exists: z.literal(false), deleted: z.literal(false) })
            .strict(),
          z
            .object({
              sessionId: z.string(),
              exists: z.literal(true),
              parentSessionId: z.string().optional(),
              deleted: z.boolean(),
              title: z.string(),
              titleSource: sessionMetaStateSchema.shape.titleSource,
              createdAt: timestampSchema,
              updatedAt: timestampSchema,
              lastOutcome: z.enum(["completed", "error", "interrupted"]).optional(),
            })
            .strict(),
        ]),
      )
      .max(256),
  })
  .strict();
export type SessionsIndexReconcileResult = z.infer<typeof sessionsIndexReconcileResultSchema>;

/** Construct the sessions-index topic key (the dual of parseSessionsIndexTopic). */
export function sessionsIndexTopic(workspaceId: string): string {
  return `sessions-index/${workspaceId}`;
}

/** Parse the sessions-index topic key ("sessions-index/<workspaceId>"). */
export function parseSessionsIndexTopic(topic: string): string | null {
  if (!topic.startsWith("sessions-index/")) return null;
  const workspaceId = topic.slice("sessions-index/".length);
  return workspaceId.length > 0 ? workspaceId : null;
}
