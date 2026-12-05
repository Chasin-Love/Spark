import { z } from "zod";

// Command and session identities must not be silently trimmed, or two different requests merge into one idempotency key.
export const identifierSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => value.trim() === value && !value.includes("\0"),
    "Identifier must be canonical",
  );
export const requestIdSchema = identifierSchema;
export const workspacePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) => /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(value) && !value.includes("\0"),
    "Expected an absolute workspace path",
  );
export const cliScopeSchema = z.strictObject({
  kind: z.literal("cli"),
  workspacePath: workspacePathSchema,
  workspaceIdentity: identifierSchema.optional(),
});
export const appProjectRefSchema = z.strictObject({
  kind: z.literal("app"),
  projectId: identifierSchema,
  sourceServerId: identifierSchema.optional(),
});
export const appWorkspaceRefSchema = z.strictObject({
  kind: z.literal("app"),
  workspacePath: workspacePathSchema,
  workspaceIdentity: identifierSchema.optional(),
  sourceServerId: identifierSchema.optional(),
});
export const appScopeSchema = z.discriminatedUnion("scope", [
  z.strictObject({
    kind: z.literal("app"),
    scope: z.literal("host"),
    sourceServerId: identifierSchema.optional(),
  }),
  appProjectRefSchema.extend({ scope: z.literal("project") }),
  appWorkspaceRefSchema.extend({ scope: z.literal("workspace") }),
]);
export const cliSessionRefSchema = cliScopeSchema.extend({ sessionId: identifierSchema });
export const appSessionRefSchema = appWorkspaceRefSchema.extend({
  sessionId: identifierSchema,
  project: appProjectRefSchema.optional(),
});
export const sessionRefSchema = z.discriminatedUnion("kind", [
  cliSessionRefSchema,
  appSessionRefSchema,
]);
export type CliScope = z.infer<typeof cliScopeSchema>;
export type AppProjectRef = z.infer<typeof appProjectRefSchema>;
export type AppWorkspaceRef = z.infer<typeof appWorkspaceRefSchema>;
export type AppScope = z.infer<typeof appScopeSchema>;
export type CliSessionRef = z.infer<typeof cliSessionRefSchema>;
export type AppSessionRef = z.infer<typeof appSessionRefSchema>;
export type SessionRef = CliSessionRef | AppSessionRef;
export type Scope = CliScope | AppScope;

// The model may pass only a session ID; the trusted side resolves it to a full reference before the usual authorization and owner checks.
// Session IDs have two historical formats, both accepted: the current `sess_<UUID v4>` and the 3.16 Host-persisted
// `session_<32hex>` / `session_<UUID>`. Reads must look up the exact original identity, never rewrite the prefix and hit another session
// （docs/session-context-tool.md「Session identity compatibility」）。
// Format validation does more than block bad values: the model once passed placeholders like "dummy", and without format constraints they traveled to authorization before being rejected,
// and the error said only "unauthorized", hiding that the ID itself was wrong.
const SESSION_ID_PATTERN = /^(?:sess|session)_[A-Za-z0-9._-]+$/;
export const sessionIdSchema = identifierSchema.regex(
  SESSION_ID_PATTERN,
  "Session id must look like sess_… or the legacy session_… form",
);
const targetMessage = "Provide exactly one of session or sessionId";

/**
 * The request identity replayed when retrying the same request (spec 0.14).
 *
 * Idempotency protection only pays off on retries, yet its cost lands on every call: `requestId` used to be required, so on the normal path the model had to
 * invent an id -- reusing one hits a conflict, while a fresh one on retry creates duplicate sessions and messages. Now the tool layer
 * injects the request identity from the execution context and returns it in the receipt; the model only echoes that value in `retryOf` when reconciling.
 */
export const retryOfSchema = identifierSchema.describe(
  "Only when retrying a request whose result was inconclusive: pass the requestId from that call's result. Leave it out otherwise, and never invent one.",
);

/**
 * Translates the port field set into the tool-facing field set: drops `requestId` in favor of an optional `retryOf`.
 *
 * The port and use-case layer `requestId` is unchanged (still the idempotency key); only "who provides it" changes.
 */
function toolShape<T extends z.ZodRawShape>(shape: T) {
  if (!("requestId" in shape)) return shape;
  const { requestId: _requestId, ...rest } = shape as T & { requestId: unknown };
  return { ...rest, retryOf: retryOfSchema.optional() };
}

/**
 * The two schemas for write operations that don't target an existing session but need an idempotent identity (currently only `CreateSession`).
 * Same rules as withSessionTarget: the port takes `requestId`, the tool surface only gets `retryOf`.
 * `portOnly` enters the port but not the tool surface (same as withSessionTarget): the extension's permission mode for session creation
 * (docs/plugins/extension-host.md §17.12); the model-facing tool schema is unchanged.
 */
export function withRequestIdentity<
  T extends z.ZodRawShape,
  P extends z.ZodRawShape = Record<never, never>,
>(shape: T, portOnly?: P) {
  const port = z.strictObject({ ...shape, ...(portOnly as P) });
  const tool = z.strictObject(toolShape(shape));
  return Object.assign(port, { tool });
}
/**
 * The two schemas for the target-session fields share one set of business field definitions:
 * - `port`: for the port and use-case layer; exactly one of `session` and `sessionId` (the full reference remains the carrier for internal routing and display).
 * - `tool`: exposed to the model by the tool layer; only the required `sessionId`.
 *
 * Spec 0.11: the model treated both fields as required and filled `session` with placeholders like "dummy", failing the whole turn.
 * It cannot reliably build this nested reference, so it no longer sees it; strictObject rejects an extra `session` outright instead of silently ignoring it.
 *
 * `portOnly` enters the port but not the tool surface: fields for trusted non-session clients (docs/plugins/extension-host.md §18.1 H10,
 * an extension's sendToSession may carry model); the model-facing tool schema is unchanged.
 */
export function withSessionTarget<
  R extends z.ZodType,
  T extends z.ZodRawShape,
  P extends z.ZodRawShape = Record<never, never>,
>(ref: R, shape: T, portOnly?: P) {
  const port = z
    .strictObject({
      session: ref.optional(),
      sessionId: sessionIdSchema.optional(),
      ...shape,
      ...(portOnly as P),
    })
    .refine(
      (value) => {
        const target = value as { session?: unknown; sessionId?: unknown };
        return (target.session === undefined) !== (target.sessionId === undefined);
      },
      { message: targetMessage },
    );
  const tool = z.strictObject({
    sessionId: sessionIdSchema.describe(
      "The target session id, for example sess_1a2b3c4d-… . Older sessions use session_… . Take it from a tool result or the user, never invent one.",
    ),
    ...toolShape(shape),
  });
  return Object.assign(port, { tool });
}

/** Input passed to the port after resolution: only the full reference, no sessionId. */
export type ResolvedTarget<T, R> = Omit<T, "session" | "sessionId"> & { session: R };

export const actionSchema = z.enum([
  "listSessions",
  "readSession",
  "createSession",
  "forkSession",
  "sendToSession",
  "waitSessions",
  "interruptSession",
  "renameSession",
  "listProjects",
  "openSession",
  "setSessionArchived",
  "setSessionPinned",
]);
export type SessionControlAction = z.infer<typeof actionSchema>;

// A trusted identity can only be built by startup assembly or a real RPC connection, never deserialized from tool JSON.
interface TrustedContextBase<S extends Scope> {
  callerId: string;
  allowedScopes: readonly S[];
  signal?: AbortSignal;
  uiTarget?: string;
  traceId?: string;
  turnId?: string;
  toolCallId?: string;
}
/**
 * Session-type caller: the model's session-control tools. The root session is the caller's own session, which self_wait checks against.
 * `caller` defaults to session type: the CLI and existing constructors omit this field with unchanged behavior (docs/plugins/extension-host.md §17.2).
 */
export interface SessionCallerContext<
  R extends SessionRef,
  S extends Scope,
> extends TrustedContextBase<S> {
  caller?: "session";
  rootSession: R;
}
/**
 * Client-type caller: a trusted non-session client (an extension built via the Host's bindClient). It has no root session, hence no
 * self_wait; its authorization scope still comes only from trusted assembly. Exists only in App contexts.
 */
export interface ClientCallerContext<S extends Scope> extends TrustedContextBase<S> {
  caller: "client";
  rootSession?: never;
}
/**
 * Client type appears only in App scope: when S has no App scope (CLI) it is never, and the CLI port's context type still holds only session type.
 * Wrapped with Extract + a tuple to avoid splitting into per-AppScope-member client types.
 */
type ClientCallerFor<S extends Scope> = [Extract<S, AppScope>] extends [never]
  ? never
  : ClientCallerContext<Extract<S, AppScope>>;
export type TrustedContext<R extends SessionRef = SessionRef, S extends Scope = Scope> =
  | SessionCallerContext<R, S>
  | ClientCallerFor<S>;
/** The CLI has only session-type callers (model tools); the context shape is unchanged. */
export type CliTrustedContext = SessionCallerContext<CliSessionRef, CliScope> & {
  /**
   * Startup-assembly-injected read-only scope: while present, list/read may reach any session in the local CLI session store.
   * It must not be reused as authorization for create/fork/send/interrupt/rename; writes still consult allowedScopes only.
   */
  readAnyLocalSession?: boolean;
};
interface AppContextFields {
  // Host-injected read-only discovery scope; must not be reused as permission for content, execution, organization or navigation operations.
  discoveryScopes?: readonly AppScope[];
}
export type AppSessionTrustedContext = SessionCallerContext<AppSessionRef, AppScope> &
  AppContextFields;
export type AppClientTrustedContext = ClientCallerContext<AppScope> & AppContextFields;
export type AppTrustedContext = AppSessionTrustedContext | AppClientTrustedContext;

// fence is an owner-verifiable authorization/generation credential. Final commit must re-validate atomically; a pre-check is not a license.
export interface AccessGrant<S extends Scope = Scope> {
  scope: S;
  fence: string;
}
export interface AccessRequest<R extends SessionRef, S extends Scope> {
  action: SessionControlAction;
  scope: S;
  session?: R;
}
export interface AccessPort<R extends SessionRef, S extends Scope> {
  authorize(context: TrustedContext<R, S>, request: AccessRequest<R, S>): Promise<AccessGrant<S>>;
}
export interface Deadline {
  expired: Promise<void>;
  close(): void;
}
export interface DeadlinePort {
  create(timeoutMs: number): Deadline;
}

export const sessionControlErrorCodeSchema = z.enum([
  "invalid_input",
  "invalid_output",
  "forbidden",
  "self_wait",
  "unavailable",
  "conflict",
  "cancelled",
  "observation_invalid",
]);
export type SessionControlErrorCode = z.infer<typeof sessionControlErrorCodeSchema>;
export class SessionControlError extends Error {
  readonly code: SessionControlErrorCode;
  constructor(code: SessionControlErrorCode, message: string) {
    super(message);
    this.name = "SessionControlError";
    this.code = code;
  }
}

export const paginationShape = {
  cursor: identifierSchema
    .optional()
    .describe(
      "The nextCursor from the previous page of this same call. Omit it for the first page.",
    ),
  limit: z.number().int().min(1).max(200).optional(),
};
export const queryShape = { query: z.string().max(4096).optional(), ...paginationShape };
export const promptSchema = z
  .string()
  .min(1)
  .max(1_000_000)
  .refine((value) => value.trim().length > 0, "Prompt must not be blank");
export const titleSchema = z.string().trim().min(1).max(1024);
export const modelSchema = identifierSchema.describe(
  "A model id from ListModels, either `modelId` or `providerId/modelId`. It must match exactly one configured model. Omit it to use the configured default.",
);
/** fork's stable boundary (spec 0.14): the source is messages[].id of ReadSession(view=messages); only the name differs. */
export const atMessageSchema = identifierSchema.describe(
  "A message id from ReadSession with view=messages — the `id` of the entry to fork at. Never invent one.",
);

/**
 * The interrupted target execution (spec 0.14): the source is the executionId in ListSessions / WaitSessions receipts; only the name differs.
 * The source field is optional -- absent while a session is idle, which means there is no interruptible execution; never guess a value.
 */
export const executionIdSchema = identifierSchema.describe(
  "The executionId reported by ListSessions or WaitSessions for this session. If neither reports one the session is not executing, so there is nothing to interrupt.",
);

export const messageSchema = z.strictObject({
  id: identifierSchema,
  role: z.enum(["user", "assistant", "system", "tool"]),
  text: z.string(),
});
export const mutationResultSchema = z.strictObject({
  status: z.enum(["applied", "rejected", "unknown"]),
  // Spec 0.14: the identity used for retries must come from a receipt; the model must not invent it.
  requestId: identifierSchema.describe(
    "This request's identity. Pass it as `retryOf` only if you must retry this exact request.",
  ),
  reason: z.string().optional(),
});
export type MutationResult = z.infer<typeof mutationResultSchema>;
export const openSessionResultSchema = z.strictObject({
  status: z.enum(["opened", "unavailable"]),
  uiTarget: identifierSchema.optional(),
  reason: z.string().optional(),
});
export type OpenSessionResult = z.infer<typeof openSessionResultSchema>;
