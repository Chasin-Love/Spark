import { z } from "zod";
import { appSessionRefSchema, sessionSummarySchema } from "@spark/session-control/contracts";
import { displayConversationRowSchema } from "#src/forge-protocol-v4/rows.js";
import { sessionPhaseSchema } from "#src/forge-protocol-v4/snapshot.js";

// The projection of the session read connection (docs/plugins/extension-host.md sections 17.3, 17.5 and 17.6, P3b):
// list row v1, session state, full row and readRows. Only adding fields does not bump the version; removing a field or changing its meaning does (section 17.6).

/** The number of distinct sessions each plugin subscribes to at the same time (session state and rows combined, section 17.5). */
export const MAX_SESSION_SUBSCRIPTIONS_PER_PLUGIN = 8;
/** The number of sessions mirrored globally at the same time (the mirror is shared among plugins). */
export const MAX_SESSION_MIRRORS = 32;
/** The byte budget of each row's JSON in every mirrored window; when exceeded, rows are dropped starting from the oldest. */
export const SESSION_MIRROR_MAX_BYTES = 8 * 1024 * 1024;
/** The JSON byte limit of a single event; when exceeded, a stale is pushed instead. */
export const SESSION_EVENT_MAX_BYTES = 1024 * 1024;
/** The maximum number of rows per page of readRows. */
export const SESSION_READ_ROWS_MAX_LIMIT = 200;
/** The maximum number of rows in a list snapshot; when there are more, truncated is attached. */
export const SESSION_LIST_MAX_ROWS = 1000;

const sessionIdSchema = z.string().min(1).max(200);

/**
 * List row v1: derived from the session-control summary, with availableActions and executionId (meaningful only to the model) removed,
 * and the source's online status added. The session and the write operations share the same session reference format, so what is read can be passed straight to a write operation.
 */
export const sessionListRowSchema = sessionSummarySchema
  .omit({ session: true, availableActions: true, executionId: true })
  .extend({
    session: appSessionRefSchema,
    sourceAvailability: z.enum(["online", "offline"]),
  });
export type SessionListRow = z.infer<typeof sessionListRowSchema>;

export const sessionListEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("snapshot"),
    rev: z.number().int().nonnegative(),
    sessions: z.array(sessionListRowSchema),
    /** True when there are more than SESSION_LIST_MAX_ROWS rows, and only the first several rows in descending updatedAt order are given. */
    truncated: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal("delta"),
    rev: z.number().int().nonnegative(),
    upserted: z.array(sessionListRowSchema),
    removed: z.array(appSessionRefSchema),
  }),
]);
export type SessionListEvent = z.infer<typeof sessionListEventSchema>;

export const sessionTargetInputSchema = z.strictObject({ sessionId: sessionIdSchema });
export type SessionTargetInput = z.infer<typeof sessionTargetInputSchema>;

/** Session state: carries only the revision and stage; the body is read on demand through readRows or onDidChangeRows. */
export const sessionConversationEventSchema = z.strictObject({
  sessionId: sessionIdSchema,
  logEpoch: z.string(),
  revision: z.number(),
  phase: sessionPhaseSchema,
});
export type SessionConversationEvent = z.infer<typeof sessionConversationEventSchema>;

/** The full row: the v4 WireConversationRow plus a placeholder row for when it cannot be understood (protocols.rows). */
export const sessionRowSchema = displayConversationRowSchema;
export type SessionRow = z.infer<typeof sessionRowSchema>;

const rowsWatermark = { logEpoch: z.string(), revision: z.number() };

export const sessionRowsEventSchema = z.discriminatedUnion("kind", [
  /** The whole mirrored window (rowId ascending). Pushed after subscribing, after a resync, and when a row is deleted. */
  z.strictObject({ kind: z.literal("reset"), ...rowsWatermark, rows: z.array(sessionRowSchema) }),
  /** Rows that were added or changed (the whole row after apply). */
  z.strictObject({
    kind: z.literal("rows"),
    ...rowsWatermark,
    upserted: z.array(sessionRowSchema),
  }),
  /** The event exceeds SESSION_EVENT_MAX_BYTES: the plugin should read the rest with readRows. */
  z.strictObject({ kind: z.literal("stale"), ...rowsWatermark }),
]);
export type SessionRowsEvent = z.infer<typeof sessionRowsEventSchema>;

export const sessionReadRowsInputSchema = z.strictObject({
  sessionId: sessionIdSchema,
  /** Takes rows with rowId < beforeRowId; when omitted, goes backward from the tail. */
  beforeRowId: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(SESSION_READ_ROWS_MAX_LIMIT),
});
export type SessionReadRowsInput = z.infer<typeof sessionReadRowsInputSchema>;

export const sessionReadRowsResultSchema = z.strictObject({
  logEpoch: z.string(),
  revision: z.number(),
  /** rowId ascending. */
  rows: z.array(sessionRowSchema),
  hasMore: z.boolean(),
});
export type SessionReadRowsResult = z.infer<typeof sessionReadRowsResultSchema>;
