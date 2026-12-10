import { z } from "zod";
import {
  SessionControlError,
  type AccessGrant,
  type AccessPort,
  type AppTrustedContext,
  type CliTrustedContext,
  type Scope,
  type SessionControlAction,
  type SessionRef,
  type TrustedContext,
} from "#session-control/contract/common";
import { assertScope, sameScope } from "#session-control/domain/reference-scope";

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new SessionControlError("invalid_input", result.error.message);
  return result.data;
}
export function parseOutput<T>(schema: z.ZodType<T>, output: unknown): T {
  const result = schema.safeParse(output);
  if (!result.success) throw new SessionControlError("invalid_output", result.error.message);
  return result.data;
}
/**
 * Resolves the tool layer's either-or target into a full reference. With only a sessionId, the trusted port looks it up in this Host or the local session store;
 * the result is equivalent to the model passing a full reference directly, and the usual authorization and owner checks still apply -- no new permission path.
 */
/**
 * Records which references were given by the caller as full references (rather than resolved from a sessionId).
 * Spec 0.10: with only a bare ID the model often fabricated references, got rejected by authorization for a guessed field, and had no next step;
 * so a fixed hint is appended to the denial. A WeakSet changes no signature and pollutes no business data; it self-cleans once references are collected.
 */
const callerProvidedRefs = new WeakSet<object>();
const SESSION_ID_HINT =
  "If you only have the session id, pass it as sessionId instead of building a session reference.";

/** On target denial, append the hint only for caller-fabricated references; existence is not consulted, so visibility elsewhere is never leaked. */
export function targetRejection(session: SessionRef | undefined, message: string): string {
  return session && callerProvidedRefs.has(session) ? `${message} ${SESSION_ID_HINT}` : message;
}

export async function resolveTarget<
  R extends SessionRef,
  T extends { session?: R; sessionId?: string },
>(
  ctx: { signal?: AbortSignal },
  input: T,
  resolve: (sessionId: string) => Promise<R | undefined>,
): Promise<Omit<T, "session" | "sessionId"> & { session: R }> {
  const { session, sessionId, ...rest } = input;
  if (session) {
    callerProvidedRefs.add(session);
    return { ...rest, session };
  }
  assertActive(ctx);
  const resolved = await resolve(sessionId!);
  assertActive(ctx);
  // Consistent with a full reference not existing in this scope: it does not reveal whether the target exists in other sources.
  if (!resolved) throw new SessionControlError("forbidden", "Target is outside the trusted scope");
  if (resolved.sessionId !== sessionId)
    throw new SessionControlError("invalid_output", "Owner resolved a different session");
  return { ...rest, session: resolved };
}
export function assertActive(ctx: { signal?: AbortSignal }): void {
  if (ctx.signal?.aborted)
    throw new SessionControlError("cancelled", "Call cancelled before owner admission");
}
export async function authorize<R extends SessionRef, S extends Scope>(
  access: AccessPort<R, S>,
  ctx: TrustedContext<R, S>,
  action: SessionControlAction,
  scope: S,
  session?: R,
): Promise<AccessGrant<S>> {
  assertActive(ctx);
  // The caller's facade is decided by the discriminant field: client type exists only in App contexts and has no root session;
  // session type looks at the root session's kind (docs/plugins/extension-host.md §17.2).
  const surface = ctx.caller === "client" ? "app" : ctx.rootSession.kind;
  // List discovery once wrongly used operation permission and missed other projects. Only these two intents select discovery; the owner still gets the original ctx.
  const discoveryScopes =
    surface === "app" && (action === "listProjects" || action === "listSessions")
      ? (ctx as AppTrustedContext).discoveryScopes
      : undefined;
  // Standalone CLI reads require no owner: when assembly declares the local session store readable, list/read skips workspace narrowing.
  // Writes never enter this branch; allowedScopes and owner checks still apply.
  const readsLocalStore =
    surface === "cli" &&
    (action === "listSessions" || action === "readSession") &&
    (ctx as CliTrustedContext).readAnyLocalSession === true &&
    scope.kind === "cli";
  if (!readsLocalStore) {
    try {
      assertScope(
        discoveryScopes ? { ...ctx, allowedScopes: discoveryScopes } : ctx,
        scope,
        session,
      );
    } catch (error) {
      // When a fabricated reference is denied, append how to fix it; error code and wording unchanged, still silent about existence elsewhere.
      if (error instanceof SessionControlError && error.code === "forbidden")
        throw new SessionControlError("forbidden", targetRejection(session, error.message));
      throw error;
    }
  }
  const grant = await access.authorize(ctx, { action, scope, ...(session ? { session } : {}) });
  assertActive(ctx);
  if (
    !grant ||
    typeof grant.fence !== "string" ||
    !grant.fence ||
    !grant.scope ||
    !sameScope(grant.scope, scope)
  )
    throw new SessionControlError("forbidden", "Access grant does not match the target scope");
  return grant;
}
