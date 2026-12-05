import { z } from "zod";
import {
  appSessionRefSchema,
  cliSessionRefSchema,
  identifierSchema,
  sessionIdSchema,
  sessionRefSchema,
  type AccessGrant,
  type Scope,
  type SessionRef,
  type TrustedContext,
} from "#session-control/contract/common";

/**
 * Spec 0.14: an operation in a receipt must be replayable verbatim into WaitSessions' operations[].
 * To that end it carries both `sessionId` (for the model) and the full `session` (for cross-layer routing and display).
 */
export const operationRefSchema = z.strictObject({
  session: sessionRefSchema,
  sessionId: sessionIdSchema.describe("The session this operation belongs to."),
  commandId: identifierSchema.describe(
    "Pass this operation straight back as one WaitSessions operation; do not rebuild it.",
  ),
});
export const cliOperationRefSchema = operationRefSchema.extend({ session: cliSessionRefSchema });
export const appOperationRefSchema = operationRefSchema.extend({ session: appSessionRefSchema });
export type OperationRef<R extends SessionRef = SessionRef> = {
  session: R;
  sessionId: string;
  commandId: string;
};
export type CliOperationRef = z.infer<typeof cliOperationRefSchema>;
export type AppOperationRef = z.infer<typeof appOperationRefSchema>;
export const operationStatusSchema = z.enum([
  "unknown",
  "idle",
  "accepted",
  "queued",
  "running",
  "completed",
  "interrupted",
  "failed",
  "needs_attention",
]);
export type OperationStatus = z.infer<typeof operationStatusSchema>;
export const operationSnapshotSchema = z.strictObject({
  operation: operationRefSchema,
  epoch: identifierSchema,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  status: operationStatusSchema,
  executionId: identifierSchema.optional(),
  reason: z.string().optional(),
  attention: z
    .strictObject({
      kind: z.enum(["approval", "question"]),
      message: z.string().optional(),
      url: z.string().url().optional(),
    })
    .optional(),
});
export type OperationSnapshot<R extends SessionRef = SessionRef> = Omit<
  z.infer<typeof operationSnapshotSchema>,
  "operation"
> & { operation: OperationRef<R> };
export const operationUpdateSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("snapshot"), snapshot: operationSnapshotSchema }),
  z.strictObject({
    type: z.literal("invalidated"),
    operation: operationRefSchema,
    reason: z.string(),
  }),
]);
export type OperationUpdate<R extends SessionRef = SessionRef> =
  | { type: "snapshot"; snapshot: OperationSnapshot<R> }
  | { type: "invalidated"; operation: OperationRef<R>; reason: string };

// initial and updates must come from the same watermark; after dedup the adapter delivers only same-epoch, strictly increasing revisions.
// Disconnects, generation changes or lost events must be explicitly invalidated. close must be idempotent, release promptly, and end pending fetches.
export interface OperationFeed<R extends SessionRef = SessionRef> {
  initial: OperationSnapshot<R>;
  updates: AsyncIterable<OperationUpdate<R>>;
  close(): Promise<void>;
}
export interface OperationObservationPort<R extends SessionRef, S extends Scope> {
  open(
    context: TrustedContext<R, S>,
    operation: OperationRef<R>,
    signal: AbortSignal,
    grant: AccessGrant<S>,
  ): Promise<OperationFeed<R>>;
}
export const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
export const MAX_WAIT_TIMEOUT_MS = 300_000;
export const waitOptionsShape = {
  mode: z.enum(["any", "all"]),
  timeoutMs: z.number().int().min(0).max(MAX_WAIT_TIMEOUT_MS).default(DEFAULT_WAIT_TIMEOUT_MS),
};
/**
 * Each operation of wait: the tool layer takes only sessionId (spec 0.11).
 *
 * The port side can no longer be "either one": since spec 0.14 an operation in a receipt carries both the full `session` (cross-layer routing)
 * and the bare `sessionId` (model use), and replaying that object verbatim is exactly the usage we support. Changed to "at least one; if both
 * are given they must point to the same session" -- accepts replays while blocking self-contradictory input.
 */
function waitTarget<R extends z.ZodType>(ref: R) {
  return z
    .strictObject({
      session: ref.optional(),
      sessionId: sessionIdSchema.optional(),
      commandId: identifierSchema,
    })
    .refine((value) => value.session !== undefined || value.sessionId !== undefined, {
      message: "Provide session or sessionId",
    })
    .refine(
      (value) => {
        const session = value.session as { sessionId?: string } | undefined;
        return !session || !value.sessionId || session.sessionId === value.sessionId;
      },
      { message: "session and sessionId must point at the same session" },
    );
}
/**
 * Spec 0.14: deliberately not strictObject -- an operation in a receipt still carries a full `session` (cross-layer routing);
 * stripping it here lets the model replay the whole operation verbatim. The only fields we may ignore are ones from our own receipts.
 */
const waitToolTarget = z.object({
  sessionId: sessionIdSchema.describe(
    "The id of the session that returned this operation, as given in its result.",
  ),
  commandId: identifierSchema.describe(
    "Replay the whole `operation` object from the create or send result; do not rebuild it.",
  ),
});
const waitToolInputSchema = z.strictObject({
  operations: z.array(waitToolTarget).min(1).max(100),
  ...waitOptionsShape,
});
export const cliWaitSessionsInputSchema = Object.assign(
  z.strictObject({
    operations: z.array(waitTarget(cliSessionRefSchema)).min(1).max(100),
    ...waitOptionsShape,
  }),
  { tool: waitToolInputSchema },
);
export const appWaitSessionsInputSchema = Object.assign(
  z.strictObject({
    operations: z.array(waitTarget(appSessionRefSchema)).min(1).max(100),
    ...waitOptionsShape,
  }),
  { tool: waitToolInputSchema },
);
export type CliWaitSessionsInput = z.input<typeof cliWaitSessionsInputSchema>;
export type AppWaitSessionsInput = z.input<typeof appWaitSessionsInputSchema>;
export const waitSessionsResultSchema = z.strictObject({
  status: z.enum(["completed", "timed_out", "cancelled", "unknown"]),
  operations: z.array(operationSnapshotSchema),
});
export type WaitSessionsResult<R extends SessionRef = SessionRef> = Omit<
  z.infer<typeof waitSessionsResultSchema>,
  "operations"
> & { operations: OperationSnapshot<R>[] };
