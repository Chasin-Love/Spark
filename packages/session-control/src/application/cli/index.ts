import {
  cliCreateSessionInputSchema,
  cliForkSessionInputSchema,
  cliInterruptSessionInputSchema,
  cliListSessionsInputSchema,
  cliReadSessionInputSchema,
  cliRenameSessionInputSchema,
  cliSendToSessionInputSchema,
  type CliSessionControl,
  type CliSessionControlDependencies,
} from "#session-control/contract/cli";
import { cliWaitSessionsInputSchema } from "#session-control/contract/observation";
import {
  mutationResultSchema,
  SessionControlError,
  type CliScope,
  type CliSessionRef,
  type CliTrustedContext,
  type SessionControlAction,
} from "#session-control/contract/common";
import {
  createSessionResultSchema,
  forkSessionResultSchema,
  listSessionsResultSchema,
  readSessionResultSchema,
  sendToSessionResultSchema,
  type CreateSessionResult,
  type ForkSessionResult,
  type ListSessionsResult,
  type ReadSessionResult,
  type SendToSessionResult,
} from "#session-control/contract/results";
import {
  assertOutputScope,
  assertOutputSession,
  defaultCliScope,
  sameSession,
  sessionScope,
} from "#session-control/domain/reference-scope";
import {
  authorize,
  parseInput,
  parseOutput,
  resolveTarget,
} from "#session-control/application/common/boundary";
import { waitForOperations } from "#session-control/application/common/wait";

export type {
  CliSessionControl,
  CliSessionControlDependencies,
} from "#session-control/contract/cli";

export function createCliSessionControl(ports: CliSessionControlDependencies): CliSessionControl {
  const accessSession = (
    ctx: CliTrustedContext,
    action: SessionControlAction,
    session: CliSessionRef,
  ) => authorize(ports.access, ctx, action, sessionScope(session) as CliScope, session);
  const target = <T extends { session?: CliSessionRef; sessionId?: string }>(
    ctx: CliTrustedContext,
    input: T,
  ) => resolveTarget(ctx, input, (sessionId) => ports.sessions.resolveSession(ctx, sessionId));
  return {
    async listSessions(ctx, raw) {
      const parsed = parseInput(cliListSessionsInputSchema, raw);
      // Spec 0.14: the workspace filter was removed from the tool surface (discovery-chain loop). The scope is always the caller's bound workspace;
      // when the local session store is readable it is not narrowed, or cross-directory historical sessions would be excluded before title matching.
      const input = { ...parsed, workspace: defaultCliScope(ctx.rootSession) };
      const listInput = ctx.readAnyLocalSession ? { ...parsed } : input;
      const grant = await authorize(ports.access, ctx, "listSessions", input.workspace);
      const result = parseOutput(
        listSessionsResultSchema,
        await ports.sessions.listSessions(ctx, listInput, grant),
      );
      for (const item of result.sessions) {
        if (item.session.kind !== "cli")
          throw new SessionControlError("invalid_output", "Owner returned a non-CLI session");
        // Without read-whole-store authorization, returned rows must fall inside the bound workspace.
        if (!ctx.readAnyLocalSession) assertOutputScope(item.session, grant.scope, ctx);
      }
      return result as ListSessionsResult<CliSessionRef>;
    },
    async readSession(ctx, raw) {
      const input = await target(ctx, parseInput(cliReadSessionInputSchema, raw));
      const grant = await accessSession(ctx, "readSession", input.session);
      const result = parseOutput(
        readSessionResultSchema,
        await ports.sessions.readSession(ctx, input, grant),
      );
      if (result.view !== input.view)
        throw new SessionControlError("invalid_output", "Owner returned a different read view");
      const returned = result.view === "summary" ? result.summary.session : result.session;
      // When reading the local session store the target may live in another workspace; the same session must still be returned, never substituted.
      if (ctx.readAnyLocalSession) {
        if (returned.kind !== "cli" || !sameSession(returned, input.session))
          throw new SessionControlError("invalid_output", "Owner returned a different session");
      } else assertOutputSession(returned, input.session, ctx);
      return result as ReadSessionResult<CliSessionRef>;
    },
    async createSession(ctx, raw) {
      const input = parseInput(cliCreateSessionInputSchema, raw);
      // Spec 0.14: cwd was removed from the tool surface -- the only legal value is the caller's bound workspace, which the implementation also
      // re-validates by realpath. Here we take the bound workspace directly and keep the "must be unique" fail-closed check.
      const bound = defaultCliScope(ctx.rootSession);
      const scopes = ctx.allowedScopes.filter(
        (scope) => scope.workspacePath === bound.workspacePath,
      );
      const [scope] = scopes;
      if (scopes.length !== 1 || !scope)
        throw new SessionControlError(
          "forbidden",
          "Creation workspace must resolve to one authorized identity",
        );
      const grant = await authorize(ports.access, ctx, "createSession", scope);
      const result = parseOutput(
        createSessionResultSchema,
        await ports.execution.createSession(ctx, input, grant),
      );
      if (result.session) assertOutputScope(result.session, grant.scope, ctx);
      if (result.operation && result.session)
        assertOutputSession(result.operation.session, result.session, ctx);
      return result as CreateSessionResult<CliSessionRef>;
    },
    async forkSession(ctx, raw) {
      const input = await target(ctx, parseInput(cliForkSessionInputSchema, raw));
      const grant = await accessSession(ctx, "forkSession", input.session);
      const result = parseOutput(
        forkSessionResultSchema,
        await ports.execution.forkSession(ctx, input, grant),
      );
      if (result.session) {
        assertOutputScope(result.session, grant.scope, ctx);
        if (result.session.sessionId === input.session.sessionId)
          throw new SessionControlError("invalid_output", "Fork must create a new root session");
      }
      return result as ForkSessionResult<CliSessionRef>;
    },
    async sendToSession(ctx, raw) {
      const input = await target(ctx, parseInput(cliSendToSessionInputSchema, raw));
      const grant = await accessSession(ctx, "sendToSession", input.session);
      const result = parseOutput(
        sendToSessionResultSchema,
        await ports.execution.sendToSession(ctx, input, grant),
      );
      assertOutputSession(result.session, input.session, ctx);
      assertOutputSession(result.operation.session, input.session, ctx);
      return result as SendToSessionResult<CliSessionRef>;
    },
    async waitSessions(ctx, raw) {
      const parsed = parseInput(cliWaitSessionsInputSchema, raw);
      // After resolution, sessionId is added back: OperationRef carries both the full reference (routing) and the bare id (receipt for the model).
      const operations = await Promise.all(
        parsed.operations.map(async (operation) => {
          const resolved = await target(ctx, operation);
          return { ...resolved, sessionId: resolved.session.sessionId };
        }),
      );
      return waitForOperations(ctx, { ...parsed, operations }, ports);
    },
    async interruptSession(ctx, raw) {
      const input = await target(ctx, parseInput(cliInterruptSessionInputSchema, raw));
      const grant = await accessSession(ctx, "interruptSession", input.session);
      return parseOutput(
        mutationResultSchema,
        await ports.execution.interruptSession(ctx, input, grant),
      );
    },
    async renameSession(ctx, raw) {
      const input = await target(ctx, parseInput(cliRenameSessionInputSchema, raw));
      const grant = await accessSession(ctx, "renameSession", input.session);
      return parseOutput(
        mutationResultSchema,
        await ports.execution.renameSession(ctx, input, grant),
      );
    },
  };
}
