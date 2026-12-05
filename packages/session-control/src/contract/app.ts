import { z } from "zod";
import {
  atMessageSchema,
  executionIdSchema,
  withRequestIdentity,
  appProjectRefSchema,
  appScopeSchema,
  appSessionRefSchema,
  appWorkspaceRefSchema,
  identifierSchema,
  modelSchema,
  paginationShape,
  promptSchema,
  queryShape,
  requestIdSchema,
  titleSchema,
  withSessionTarget,
  type AccessGrant,
  type AccessPort,
  type AppScope,
  type AppSessionRef,
  type AppTrustedContext,
  type DeadlinePort,
  type MutationResult,
  type OpenSessionResult,
  type ResolvedTarget,
} from "#session-control/contract/common";
import {
  type AppWaitSessionsInput,
  type OperationObservationPort,
  type WaitSessionsResult,
} from "#session-control/contract/observation";
import {
  type CreateSessionResult,
  type ForkSessionResult,
  listSessionsResultSchema,
  sessionSummarySchema,
  type ReadSessionResult,
  type SendToSessionResult,
} from "#session-control/contract/results";

// Spec 0.14: host was removed -- it is the id of an already-connected Source Server and no tool returns candidates;
// omitting it searches all connected sources, which was already correct. If targeting is ever needed, receipts should group by source.
export const appListProjectsInputSchema = z.strictObject({
  query: z.string().max(4096).optional(),
});
// Spec 0.14: the workspace filter was removed -- the model would need ListSessions to obtain a workspace reference,
// which is exactly what it would filter; the discovery chain would loop. project has a working discovery chain via ListProjects.
export const appListSessionsInputSchema = z.strictObject({
  project: appProjectRefSchema
    .optional()
    .describe("A project from ListProjects, replayed exactly as that result returned it."),
  archived: z.enum(["exclude", "include", "only"]).default("exclude"),
  ...queryShape,
});
// With filters omitted, search the discovery scope.
export type AppResolvedListSessionsInput = z.output<typeof appListSessionsInputSchema>;
export const appReadSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  view: z.enum(["summary", "messages"]),
  ...paginationShape,
});
/** Optional permission mode when a client-type caller creates a session (the three tiers of the host permission menu, §17.12). */
export const appClientSessionModeSchema = z.enum(["build", "guarded", "yolo"]);
export type AppClientSessionMode = z.infer<typeof appClientSessionModeSchema>;
export const appCreateSessionInputSchema = withRequestIdentity(
  {
    project: appProjectRefSchema.describe(
      "A project from ListProjects, replayed exactly as that result returned it.",
    ),
    prompt: promptSchema,
    model: modelSchema.optional(),
    requestId: requestIdSchema,
  },
  // mode is only for clients (extensions, docs/plugins/extension-host.md §17.12): port-only, never tool-facing; session-type callers passing it are rejected by the App owner.
  { mode: appClientSessionModeSchema.optional() },
);
export const appForkSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  atMessage: atMessageSchema,
  requestId: requestIdSchema,
});
// model is only for client-type callers (extensions, §18.1 H10): port-only, never tool-facing; session-type callers passing it are rejected by the App owner.
export const appSendToSessionInputSchema = withSessionTarget(
  appSessionRefSchema,
  { prompt: promptSchema, requestId: requestIdSchema },
  { model: modelSchema.optional() },
);
export const appInterruptSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  expectedExecutionId: executionIdSchema,
  requestId: requestIdSchema,
});
export const appRenameSessionInputSchema = withSessionTarget(appSessionRefSchema, {
  title: titleSchema,
  requestId: requestIdSchema,
});
// Spec 0.14: uiTarget was removed -- it is an Electron window id (window:<id>) whose legal values the model cannot know;
// omitting it opens in the initiator's bound window, which was already correct. Routing by bound window is the trusted context's job.
export const appOpenSessionInputSchema = withSessionTarget(appSessionRefSchema, {});
export const appSetSessionArchivedInputSchema = withSessionTarget(appSessionRefSchema, {
  archived: z.boolean(),
  requestId: requestIdSchema,
});
export const appSetSessionPinnedInputSchema = withSessionTarget(appSessionRefSchema, {
  pinned: z.boolean(),
  requestId: requestIdSchema,
});
export const appSearchScopeSchema = z.strictObject({
  scopes: z.array(appScopeSchema),
  unavailableSources: z.array(
    z.strictObject({ sourceServerId: identifierSchema, reason: z.string() }),
  ),
});
export type AppSearchScope = z.infer<typeof appSearchScopeSchema>;
export const listProjectsResultSchema = z.strictObject({
  projects: z.array(z.strictObject({ project: appProjectRefSchema, title: z.string() })),
  searchScope: appSearchScopeSchema,
});
// The App list must explain the real search scope; the CLI keeps the original list schema.
export const appListSessionsResultSchema = listSessionsResultSchema.extend({
  sessions: z.array(sessionSummarySchema.extend({ session: appSessionRefSchema })),
  searchScope: appSearchScopeSchema,
});
export type AppListSessionsResult = z.infer<typeof appListSessionsResultSchema>;
export type AppListProjectsInput = z.infer<typeof appListProjectsInputSchema>;
export type AppListSessionsInput = z.input<typeof appListSessionsInputSchema>;
export type AppCreateSessionInput = z.infer<typeof appCreateSessionInputSchema>;
// Port input has already been resolved by the use case into a full reference; for tool-layer input see *InputSchema.
type Resolved<S extends z.ZodType> = ResolvedTarget<z.infer<S>, AppSessionRef>;
export type AppReadSessionInput = Resolved<typeof appReadSessionInputSchema>;
export type AppForkSessionInput = Resolved<typeof appForkSessionInputSchema>;
export type AppSendToSessionInput = Resolved<typeof appSendToSessionInputSchema>;
export type AppInterruptSessionInput = Resolved<typeof appInterruptSessionInputSchema>;
export type AppRenameSessionInput = Resolved<typeof appRenameSessionInputSchema>;
export type AppOpenSessionInput = Resolved<typeof appOpenSessionInputSchema>;
export type AppSetSessionArchivedInput = Resolved<typeof appSetSessionArchivedInputSchema>;
export type AppSetSessionPinnedInput = Resolved<typeof appSetSessionPinnedInputSchema>;
export type ListProjectsResult = z.infer<typeof listProjectsResultSchema>;

export interface AppSessionQueryPort {
  /** Resolves a product session by session ID only within the caller's bound Host; no cross-source search; undefined when missing. */
  resolveSession(ctx: AppTrustedContext, sessionId: string): Promise<AppSessionRef | undefined>;
  listSessions(
    ctx: AppTrustedContext,
    input: AppResolvedListSessionsInput,
    grants: readonly AccessGrant<AppScope>[],
  ): Promise<AppListSessionsResult>;
  readSession(
    ctx: AppTrustedContext,
    input: AppReadSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<ReadSessionResult<AppSessionRef>>;
}
export interface AppSessionExecutionPort {
  createSession(
    ctx: AppTrustedContext,
    input: AppCreateSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<CreateSessionResult<AppSessionRef>>;
  forkSession(
    ctx: AppTrustedContext,
    input: AppForkSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<ForkSessionResult<AppSessionRef>>;
  sendToSession(
    ctx: AppTrustedContext,
    input: AppSendToSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<SendToSessionResult<AppSessionRef>>;
  interruptSession(
    ctx: AppTrustedContext,
    input: AppInterruptSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<MutationResult>;
  renameSession(
    ctx: AppTrustedContext,
    input: AppRenameSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<MutationResult>;
}
export interface AppProjectPort {
  listProjects(
    ctx: AppTrustedContext,
    input: AppListProjectsInput,
    grants: readonly AccessGrant<AppScope>[],
  ): Promise<ListProjectsResult>;
}
export interface AppOrganizationPort {
  setSessionArchived(
    ctx: AppTrustedContext,
    input: AppSetSessionArchivedInput,
    grant: AccessGrant<AppScope>,
  ): Promise<MutationResult>;
  setSessionPinned(
    ctx: AppTrustedContext,
    input: AppSetSessionPinnedInput,
    grant: AccessGrant<AppScope>,
  ): Promise<MutationResult>;
}
export interface UiNavigationPort {
  openSession(
    ctx: AppTrustedContext,
    input: AppOpenSessionInput,
    grant: AccessGrant<AppScope>,
  ): Promise<OpenSessionResult>;
}
export interface AppSessionControlDependencies {
  access: AccessPort<AppSessionRef, AppScope>;
  sessions: AppSessionQueryPort;
  execution: AppSessionExecutionPort;
  observations: OperationObservationPort<AppSessionRef, AppScope>;
  projects: AppProjectPort;
  organization: AppOrganizationPort;
  navigation?: UiNavigationPort;
  deadlines: DeadlinePort;
}
/** The use-case entry accepts tool-layer input: the target session may be a full reference or a bare sessionId. */
export interface AppSessionControl {
  listProjects(ctx: AppTrustedContext, input: AppListProjectsInput): Promise<ListProjectsResult>;
  listSessions(ctx: AppTrustedContext, input: AppListSessionsInput): Promise<AppListSessionsResult>;
  readSession(
    ctx: AppTrustedContext,
    input: z.input<typeof appReadSessionInputSchema>,
  ): Promise<ReadSessionResult<AppSessionRef>>;
  createSession(
    ctx: AppTrustedContext,
    input: AppCreateSessionInput,
  ): Promise<CreateSessionResult<AppSessionRef>>;
  forkSession(
    ctx: AppTrustedContext,
    input: z.input<typeof appForkSessionInputSchema>,
  ): Promise<ForkSessionResult<AppSessionRef>>;
  sendToSession(
    ctx: AppTrustedContext,
    input: z.input<typeof appSendToSessionInputSchema>,
  ): Promise<SendToSessionResult<AppSessionRef>>;
  waitSessions(
    ctx: AppTrustedContext,
    input: AppWaitSessionsInput,
  ): Promise<WaitSessionsResult<AppSessionRef>>;
  interruptSession(
    ctx: AppTrustedContext,
    input: z.input<typeof appInterruptSessionInputSchema>,
  ): Promise<MutationResult>;
  renameSession(
    ctx: AppTrustedContext,
    input: z.input<typeof appRenameSessionInputSchema>,
  ): Promise<MutationResult>;
  openSession(
    ctx: AppTrustedContext,
    input: z.input<typeof appOpenSessionInputSchema>,
  ): Promise<OpenSessionResult>;
  setSessionArchived(
    ctx: AppTrustedContext,
    input: z.input<typeof appSetSessionArchivedInputSchema>,
  ): Promise<MutationResult>;
  setSessionPinned(
    ctx: AppTrustedContext,
    input: z.input<typeof appSetSessionPinnedInputSchema>,
  ): Promise<MutationResult>;
}
