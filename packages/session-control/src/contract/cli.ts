import { z } from "zod";
import {
  atMessageSchema,
  executionIdSchema,
  withRequestIdentity,
  cliScopeSchema,
  cliSessionRefSchema,
  identifierSchema,
  modelSchema,
  paginationShape,
  promptSchema,
  queryShape,
  requestIdSchema,
  titleSchema,
  withSessionTarget,
  workspacePathSchema,
  type AccessGrant,
  type AccessPort,
  type CliScope,
  type CliSessionRef,
  type CliTrustedContext,
  type DeadlinePort,
  type MutationResult,
  type ResolvedTarget,
} from "#session-control/contract/common";
import {
  type CliWaitSessionsInput,
  type OperationObservationPort,
  type WaitSessionsResult,
} from "#session-control/contract/observation";
import {
  type CreateSessionResult,
  type ForkSessionResult,
  type ListSessionsResult,
  type ReadSessionResult,
  type SendToSessionResult,
} from "#session-control/contract/results";

// Spec 0.14: the workspace filter was removed -- the model would need ListSessions to obtain a workspace reference,
// which is exactly what it would filter; the discovery chain would loop. A standalone CLI binds exactly one workspace anyway.
export const cliListSessionsInputSchema = z.strictObject({ ...queryShape });
export const cliReadSessionInputSchema = withSessionTarget(cliSessionRefSchema, {
  view: z.enum(["summary", "messages"]),
  ...paginationShape,
});
// Spec 0.14: cwd was removed -- the only legal value is the bound workspace (the implementation validates by realpath; mismatch is forbidden),
// and the tool already knows it; making the model repeat it only fails on symlinks or trailing slashes.
export const cliCreateSessionInputSchema = withRequestIdentity({
  prompt: promptSchema,
  model: modelSchema.optional(),
  requestId: requestIdSchema,
});
export const cliForkSessionInputSchema = withSessionTarget(cliSessionRefSchema, {
  atMessage: atMessageSchema,
  requestId: requestIdSchema,
});
export const cliSendToSessionInputSchema = withSessionTarget(cliSessionRefSchema, {
  prompt: promptSchema,
  requestId: requestIdSchema,
});
export const cliInterruptSessionInputSchema = withSessionTarget(cliSessionRefSchema, {
  expectedExecutionId: executionIdSchema,
  requestId: requestIdSchema,
});
export const cliRenameSessionInputSchema = withSessionTarget(cliSessionRefSchema, {
  title: titleSchema,
  requestId: requestIdSchema,
});
export type CliListSessionsInput = z.infer<typeof cliListSessionsInputSchema>;
export type CliCreateSessionInput = z.infer<typeof cliCreateSessionInputSchema>;
// Port input has already been resolved by the use case into a full reference; for tool-layer input see *InputSchema.
export type CliReadSessionInput = ResolvedTarget<
  z.infer<typeof cliReadSessionInputSchema>,
  CliSessionRef
>;
export type CliForkSessionInput = ResolvedTarget<
  z.infer<typeof cliForkSessionInputSchema>,
  CliSessionRef
>;
export type CliSendToSessionInput = ResolvedTarget<
  z.infer<typeof cliSendToSessionInputSchema>,
  CliSessionRef
>;
export type CliInterruptSessionInput = ResolvedTarget<
  z.infer<typeof cliInterruptSessionInputSchema>,
  CliSessionRef
>;
export type CliRenameSessionInput = ResolvedTarget<
  z.infer<typeof cliRenameSessionInputSchema>,
  CliSessionRef
>;

export interface CliSessionQueryPort {
  /** Resolves a full reference by session ID in the local CLI session store; returns undefined when missing. Does not check owner. */
  resolveSession(ctx: CliTrustedContext, sessionId: string): Promise<CliSessionRef | undefined>;
  /** An absent workspace means reading all root sessions of the local session store (only with readAnyLocalSession). */
  listSessions(
    ctx: CliTrustedContext,
    input: CliListSessionsInput,
    grant: AccessGrant<CliScope>,
  ): Promise<ListSessionsResult<CliSessionRef>>;
  readSession(
    ctx: CliTrustedContext,
    input: CliReadSessionInput,
    grant: AccessGrant<CliScope>,
  ): Promise<ReadSessionResult<CliSessionRef>>;
}
export interface CliSessionExecutionPort {
  createSession(
    ctx: CliTrustedContext,
    input: CliCreateSessionInput,
    grant: AccessGrant<CliScope>,
  ): Promise<CreateSessionResult<CliSessionRef>>;
  forkSession(
    ctx: CliTrustedContext,
    input: CliForkSessionInput,
    grant: AccessGrant<CliScope>,
  ): Promise<ForkSessionResult<CliSessionRef>>;
  sendToSession(
    ctx: CliTrustedContext,
    input: CliSendToSessionInput,
    grant: AccessGrant<CliScope>,
  ): Promise<SendToSessionResult<CliSessionRef>>;
  interruptSession(
    ctx: CliTrustedContext,
    input: CliInterruptSessionInput,
    grant: AccessGrant<CliScope>,
  ): Promise<MutationResult>;
  renameSession(
    ctx: CliTrustedContext,
    input: CliRenameSessionInput,
    grant: AccessGrant<CliScope>,
  ): Promise<MutationResult>;
}
export interface CliSessionControlDependencies {
  access: AccessPort<CliSessionRef, CliScope>;
  sessions: CliSessionQueryPort;
  execution: CliSessionExecutionPort;
  observations: OperationObservationPort<CliSessionRef, CliScope>;
  deadlines: DeadlinePort;
}
/** The use-case entry accepts tool-layer input: the target session may be a full reference or a bare sessionId. */
export interface CliSessionControl {
  listSessions(
    ctx: CliTrustedContext,
    input: CliListSessionsInput,
  ): Promise<ListSessionsResult<CliSessionRef>>;
  readSession(
    ctx: CliTrustedContext,
    input: z.input<typeof cliReadSessionInputSchema>,
  ): Promise<ReadSessionResult<CliSessionRef>>;
  createSession(
    ctx: CliTrustedContext,
    input: CliCreateSessionInput,
  ): Promise<CreateSessionResult<CliSessionRef>>;
  forkSession(
    ctx: CliTrustedContext,
    input: z.input<typeof cliForkSessionInputSchema>,
  ): Promise<ForkSessionResult<CliSessionRef>>;
  sendToSession(
    ctx: CliTrustedContext,
    input: z.input<typeof cliSendToSessionInputSchema>,
  ): Promise<SendToSessionResult<CliSessionRef>>;
  waitSessions(
    ctx: CliTrustedContext,
    input: CliWaitSessionsInput,
  ): Promise<WaitSessionsResult<CliSessionRef>>;
  interruptSession(
    ctx: CliTrustedContext,
    input: z.input<typeof cliInterruptSessionInputSchema>,
  ): Promise<MutationResult>;
  renameSession(
    ctx: CliTrustedContext,
    input: z.input<typeof cliRenameSessionInputSchema>,
  ): Promise<MutationResult>;
}
