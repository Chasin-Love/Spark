// Orchestration of managed worktrees (docs/git/worktree.md sections 3.3-3.6, 3.11, 8).
// This service is the only executor of the worktree lifecycle; git operations, task rows, session commands and terminal queries are all done through injected ports.
// Creation records exist only in memory and are the only data source of the creation phase; the renderer only subscribes and does not derive.
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { Emitter } from "@spark/rpc";
import {
  MANAGED_WORKTREE_OUTPUT_LIMIT,
  type CreateManagedWorktreeResult,
  type ManagedWorktreeCreation,
  type ManagedWorktreeCreationSettlement,
  type ManagedWorktreeError,
} from "@spark/shared";
import {
  isPathInside,
  mapProjectRootsIntoWorktree,
  isSamePath,
} from "@spark/shared/managed-worktree";
import {
  COMMAND_QUERY_UNAVAILABLE_REASON,
  type CommandAck,
  type CommandEnvelope,
  type CommandKey,
} from "@spark/shared/zcode-protocol-v4";
import type { ManagedWorktreeServicePorts } from "#src/managed-worktree-tasks/ports.js";
import { createWorktreeRemoval, errorOf } from "#src/managed-worktree-tasks/removal.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  IManagedWorktreeService,
  ManagedWorktreeGroup,
  ManagedWorktreeWorkspace,
  StartManagedWorktreeCreationResult,
} from "./contract.js";

const log = createServiceLogger("managed-worktree");
/** It cannot be confirmed whether the last session command was executed; the caller must not do destructive cleanup (section 3.5). */
const COMMAND_UNCONFIRMED_ERROR = "worktree.command-unconfirmed";
/** A leftover worktree still has a busy session, and cannot be deleted. */
const WORKTREE_IN_USE_ERROR = "worktree.worktree-in-use";
/** The request failed when asking the CLI to unload sessions in a leftover worktree. */
const SESSION_CLOSE_FAILED_ERROR = "worktree.session-close-failed";
/** These errors mean the operation was rejected and no session command was sent; the creation record keeps its original failed state. */
const REJECTED_ACTION_ERRORS: ReadonlySet<string> = new Set([
  COMMAND_UNCONFIRMED_ERROR,
  WORKTREE_IN_USE_ERROR,
  SESSION_CLOSE_FAILED_ERROR,
]);
/** The same format as the session ID pre-allocated by commandFactory, and the CLI accepts it as an ordinary session ID. */
const SESSION_ID_PREFIX = "sess_";

interface CreationState {
  record: ManagedWorktreeCreation;
  /** The original command: createSession for a new task, forkAssistant for a fork. */
  envelope: CommandEnvelope;
  /** The checkout source directory of the worktree: the project's main directory for a new task, the parent task's cwd for a fork. */
  sourcePath: string;
  workspaceIdentity?: string;
  /** Saved after the worktree is built, and reused when retrying session creation. */
  created: Extract<CreateManagedWorktreeResult, { ok: true }> | null;
  /** The pre-allocated session ID (new task) or child session ID (fork), unchanged on retry. */
  sessionId: string;
  /**
   * The last session command sent to the CLI and its expected session ID. A session startup failure may only be an unknown result (a request exception),
   * and before abandoning, the CLI is queried by it to see whether it has been executed (section 3.5).
   */
  sentCommand: { key: CommandKey; sessionId: string } | null;
  /**
   * The command ID used by this send: initially the original command's ID; replaced with a new one when the CLI confirms the previous command was not executed (section 3.5).
   * The original command ID is still used for the idempotent lookup of startNewTask / forkToWorktree.
   */
  commandId: string;
  /** true after choosing 'do not use worktree': sessionId has been replaced with the ID of the project main directory session, and everything afterwards is sent in the main directory. */
  localMode: boolean;
  running: boolean;
}

function isAccepted(ack: CommandAck): boolean {
  return ack.status === "accepted" || ack.status === "duplicate";
}

function startedSessionId(ack: CommandAck, expected: string): string {
  return ack.result?.type === "forkAssistant" || ack.result?.type === "createSession"
    ? ack.result.sessionId
    : expected;
}

function sessionIdOf(envelope: CommandEnvelope): string | undefined {
  const value = (envelope.payload as { sessionId?: unknown } | null)?.sessionId;
  return typeof value === "string" && value ? value : undefined;
}

export function createManagedWorktreeService(
  ports: ManagedWorktreeServicePorts,
): IManagedWorktreeService {
  const now = ports.now ?? Date.now;
  const creations = new Map<string, CreationState>();
  const changeEmitter = new Emitter<ManagedWorktreeCreation[]>();
  const settleEmitter = new Emitter<ManagedWorktreeCreationSettlement>();

  function snapshot(): ManagedWorktreeCreation[] {
    return [...creations.values()].map((state) => ({ ...state.record }));
  }

  function publish(): void {
    changeEmitter.fire(snapshot());
    ports.reportCreatingCount?.(
      [...creations.values()].filter((state) => state.record.phase !== "failed").length,
    );
  }

  function appendOutput(state: CreationState, text: string): void {
    const output = state.record.output + text;
    state.record.output =
      output.length > MANAGED_WORKTREE_OUTPUT_LIMIT
        ? output.slice(output.length - MANAGED_WORKTREE_OUTPUT_LIMIT)
        : output;
    publish();
  }

  function fail(state: CreationState, error: ManagedWorktreeError): void {
    state.record.phase = "failed";
    state.record.error = error;
    log.warn(undefined, "Failed to create the worktree", {
      creationId: state.record.id,
      kind: state.record.kind,
      code: error.code,
      // detail is a structured reason code or a git stderr summary, and contains no user input.
      detail: error.detail,
    });
    publish();
  }

  function settle(state: CreationState, settlement: ManagedWorktreeCreationSettlement): void {
    creations.delete(state.record.id);
    // Send the end event first and then push the list: the renderer first switches to the real session, to avoid an empty draft flashing after the creation view disappears.
    settleEmitter.fire(settlement);
    publish();
    void ports.afterChange?.();
  }

  function assertLocal(): void {
    if (!ports.isLocalHost) throw new Error("worktree.local-only");
  }

  async function requireProject(projectId: string) {
    assertLocal();
    const project = (await ports.repository())
      .readTree({ includeTasks: false })
      .projects.find((item) => item.id === projectId && !item.deleted);
    if (!project) throw new Error("project.not-found");
    return project;
  }

  /**
   * The additional directories of a worktree task (I3/I16, section 2.1): a root inside the source repository maps to the corresponding path in the worktree,
   * directories that do not exist at the starting point are not added; a worktree task must not get write permission to the source repository's main checkout.
   */
  async function explicitDirectories(
    projectId: string,
    placement: { sourceRoot: string; worktreeRoot: string; cwd: string },
  ): Promise<string[]> {
    const project = await requireProject(projectId);
    const candidates = mapProjectRootsIntoWorktree(
      project.roots.map((root) => root.rootPath),
      placement,
    );
    const exists = await Promise.all(
      candidates.map((path) =>
        stat(path).then(
          (stats) => stats.isDirectory(),
          () => false,
        ),
      ),
    );
    return candidates.filter((_, index) => exists[index]);
  }

  const removal = createWorktreeRemoval({
    ports,
    requireProject,
    // A worktree under creation is handled by 'abandon' of the creation record, and may not be deleted from the management dialog (section 3.11).
    isCreatingAt: (worktreeRoot) =>
      [...creations.values()].some(
        (state) =>
          state.record.worktreePath !== null && isSamePath(state.record.worktreePath, worktreeRoot),
      ),
  });
  const releaseCliSessionsUnder = removal.releaseCliSessionsUnder;

  function requireState(creationId: string): CreationState {
    const state = creations.get(creationId);
    if (!state) throw new Error("worktree.creation-not-found");
    return state;
  }

  /**
   * Unload the resident sessions in this creation record's worktree left behind by the failed session command (section 3.5). The worktree was newly created by this creation,
   * and in it there are only sessions produced by this record. Busy -> WORKTREE_IN_USE_ERROR; request failed -> SESSION_CLOSE_FAILED_ERROR.
   */
  async function unloadFailedSessionsIn(state: CreationState, worktreePath: string): Promise<void> {
    let cli: { released: string[]; busy: string[] };
    try {
      cli = await releaseCliSessionsUnder(
        state.record.projectId,
        [{ workspacePath: state.record.workspacePath }],
        worktreePath,
      );
    } catch (error) {
      log.warn(undefined, "Failed to unload the sessions in the leftover worktree", {
        creationId: state.record.id,
        error: String(error),
      });
      throw new Error(SESSION_CLOSE_FAILED_ERROR);
    }
    if (cli.busy.length > 0) throw new Error(WORKTREE_IN_USE_ERROR);
  }

  /**
   * A worktree left over after creation failed; it has no visible task (only a reservation row with no CLI fact yet), and can be force-deleted.
   * When the reservation row already has a CLI fact the session already exists: do not delete the worktree, and return false (section 3.5).
   */
  async function discardWorktree(state: CreationState): Promise<boolean> {
    // Cause of the bug: the reservation row carries worktree_root and was once kept after abandon, and the deletion check treated it as a task in use,
    // so the leftover worktree could not be cleaned up in the management dialog (section 3.5). First revoke the reservation, then delete the directory.
    const release = (await ports.repository()).releaseReservedTask({
      task: {
        workspacePath: state.record.workspacePath,
        ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
        taskId: state.sessionId,
      },
    });
    // Reason for the fix: the return value was once ignored and the directory force-deleted; when the session was already created by the CLI, this would delete the real task's cwd and changes.
    // Only kept (the row already has a CLI fact) means the session already exists; absent (never reserved or already revoked) can go on with cleanup.
    if (release === "kept") return false;
    const path = state.created?.worktree.path ?? state.record.worktreePath;
    if (!path) return true;
    // A failed createSession may have already left a draft session in the CLI (when the first message fails the CLI does not clean up the record). Before deleting the directory,
    // first ask the CLI to unload the resident sessions in this worktree, to avoid a session staying resident on a deleted directory (section 3.5).
    await unloadFailedSessionsIn(state, path);
    const result = await ports.git.remove({ path, force: true });
    if (!result.ok && result.error.code !== "not-managed")
      log.warn(undefined, "Failed to clean the leftover worktree, leaving it for the management dialog", {
        creationId: state.record.id,
        code: result.error.code,
      });
    state.created = null;
    state.record.worktreePath = null;
    return true;
  }

  /**
   * Query the verdict of the last session command. Reason for the fix: when the query request itself threw (connection broken and so on), under 'do not use worktree' it was once
   * recorded as a session startup failure, while the other two operations threw it as is; the three are unified as 'cannot confirm' (section 3.5).
   */
  async function queryPreviousCommand(
    target: Parameters<ManagedWorktreeServicePorts["agent"]["queryCommandResult"]>[0],
  ) {
    try {
      return await ports.agent.queryCommandResult(target);
    } catch (error) {
      log.warn(undefined, "Failed to query the session command result", { error: String(error) });
      throw new Error(COMMAND_UNCONFIRMED_ERROR);
    }
  }

  /**
   * Before abandon, 'do not use worktree' or retry, confirm with the CLI whether the last issued session command has been executed (section 3.5).
   * 'Session startup failure' may only be an unknown result (request exception, connection broken), and the CLI is the only party that can answer; no timeout is used to infer.
   * - Executed: end the creation record as 'session started', and return true.
   * - Cannot confirm: throw, and the creation record stays failed.
   * - Confirmed unsuccessful: revoke the old reservation, switch to a new session ID and command ID, and return false (see the comment below for the reason).
   */
  async function resolvePreviousAttempt(state: CreationState): Promise<boolean> {
    const sent = state.sentCommand;
    if (!sent) return false;
    const result = await queryPreviousCommand({
      workspacePath: state.record.workspacePath,
      ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
      key: sent.key,
    });
    if (result !== "unknown" && isAccepted(result)) {
      settleStarted(state, startedSessionId(result, sent.sessionId));
      return true;
    }
    // Reason for the fix: when the CLI fails to read the command record it returns failed + queryUnavailable instead of throwing; it was once treated as 'not executed',
    // went on to revoke the reservation and force-delete the directory, and could delete the real session's cwd. When it cannot be confirmed, no destructive cleanup is done (section 3.5).
    if (result !== "unknown" && result.reasonCode === COMMAND_QUERY_UNAVAILABLE_REASON)
      throw new Error(COMMAND_UNCONFIRMED_ERROR);
    // Confirmed unsuccessful: switch to a new session ID and command ID. Reason for the fix: the CLI's createSession first builds the session record and then sends the first
    // message, and when the first message fails the record is not cleaned up; resending with the old session ID would report the session already exists, and the record could never recover (section 3.5).
    // Revoke the reservation of the old ID first; a row that already has a CLI fact means the session already exists, and ends as 'session started'.
    const release = (await ports.repository()).releaseReservedTask({
      task: {
        workspacePath: state.record.workspacePath,
        ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
        taskId: state.sessionId,
      },
    });
    if (release === "kept") {
      settleStarted(state, state.sessionId);
      return true;
    }
    // After confirming it is not a real task, in worktree mode unload the draft left by the failure (the same order as discardWorktree):
    // otherwise it stays resident in the worktree, and a later force deletion would be rejected as 'a task is using it'. It used to unload first and judge afterwards,
    // and when the real task was busy it would be blocked as 'worktree in use'. Sessions in the main directory cannot be unloaded wholesale by directory, and are not handled.
    if (!state.localMode && state.created)
      await unloadFailedSessionsIn(state, state.created.worktree.path);
    state.sessionId = `${SESSION_ID_PREFIX}${randomUUID()}`;
    state.commandId = randomUUID();
    // The previous command already has a conclusion, and is no longer queried by it afterwards.
    state.sentCommand = null;
    return false;
  }

  /** Send the first message in the project main directory ('do not use worktree' and retries after it). */
  async function sendLocal(state: CreationState): Promise<void> {
    const commandId = state.commandId;
    state.record.phase = "starting-session";
    state.record.error = null;
    publish();
    state.sentCommand = { key: { sessionId: null, commandId }, sessionId: state.sessionId };
    const ack = await ports.agent.sendCommand({
      workspacePath: state.record.workspacePath,
      projectId: state.record.projectId,
      envelope: {
        ...state.envelope,
        commandId,
        payload: {
          ...(state.envelope.payload as Record<string, unknown>),
          sessionId: state.sessionId,
        },
      },
    });
    if (!isAccepted(ack)) {
      fail(state, errorOf("session-failed", ack.reasonCode ?? ack.status));
      return;
    }
    settleStarted(state, startedSessionId(ack, state.sessionId));
  }

  function settleStarted(state: CreationState, sessionId: string): void {
    log.info(undefined, "The worktree task started", {
      creationId: state.record.id,
      kind: state.record.kind,
      sessionId,
    });
    settle(state, {
      creationId: state.record.id,
      outcome: "session-started",
      workspacePath: state.record.workspacePath,
      sessionId,
    });
  }

  async function createWorktree(state: CreationState): Promise<boolean> {
    const created = await ports.git.create(
      {
        sourcePath: state.sourcePath,
        ...(state.record.ref ? { startRef: state.record.ref } : {}),
        // The new worktree of a fork is a copy of the parent task cwd's current state, and brings in uncommitted changes (section 3.6).
        ...(state.record.kind === "fork" ? { carryChanges: true } : {}),
      },
      {
        onOutput: (text) => appendOutput(state, text),
        onPathAllocated: (path) => {
          state.record.worktreePath = path;
          publish();
        },
      },
    );
    if (!created.ok) {
      state.record.worktreePath = null;
      fail(state, created.error);
      return false;
    }
    state.created = created;
    state.record.worktreePath = created.worktree.path;
    return true;
  }

  async function startSession(state: CreationState): Promise<void> {
    const created = state.created!;
    state.record.phase = "starting-session";
    state.record.error = null;
    publish();
    const repository = await ports.repository();
    const worktreeCreation = {
      path: created.worktree.path,
      sha: created.worktree.head ?? "",
      ref: state.record.ref,
      output: state.record.output,
    };
    // Written before the CLI writes the task row: workspace = project, and cwd and the worktree root are written only once here (section 6.6.1).
    repository.reserveCreatedTask({
      task: {
        workspacePath: state.record.workspacePath,
        ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
        taskId: state.sessionId,
      },
      projectId: state.record.projectId,
      cwd: created.cwd,
      worktreeRoot: created.worktree.path,
      additionalDirectories: await explicitDirectories(state.record.projectId, {
        sourceRoot: created.worktree.sourceRoot,
        worktreeRoot: created.worktree.path,
        cwd: created.cwd,
      }),
    });
    const payload = state.envelope.payload as Record<string, unknown>;
    const envelope: CommandEnvelope =
      state.record.kind === "new-task"
        ? {
            ...state.envelope,
            commandId: state.commandId,
            payload: { ...payload, sessionId: state.sessionId, cwd: created.cwd, worktreeCreation },
          }
        : {
            ...state.envelope,
            commandId: state.commandId,
            payload: {
              ...payload,
              targetCwd: { cwd: created.cwd, childSessionId: state.sessionId, worktreeCreation },
            },
          };
    state.sentCommand = {
      key: {
        sessionId: state.record.kind === "new-task" ? null : (state.envelope.sessionId ?? null),
        commandId: envelope.commandId,
      },
      sessionId: state.sessionId,
    };
    const ack = await ports.agent.sendCommand({
      workspacePath: state.record.workspacePath,
      ...(state.workspaceIdentity ? { workspaceIdentity: state.workspaceIdentity } : {}),
      ...(state.record.kind === "new-task" ? { projectId: state.record.projectId } : {}),
      envelope,
    });
    if (!isAccepted(ack)) {
      // The worktree is kept: a retry only redoes session creation, and before resending first confirm with the CLI the result of this command (section 3.5).
      fail(state, errorOf("session-failed", ack.reasonCode ?? ack.status));
      return;
    }
    settleStarted(state, startedSessionId(ack, state.sessionId));
  }

  async function run(state: CreationState): Promise<void> {
    if (state.running) return;
    state.running = true;
    try {
      if (!state.created) {
        state.record.phase = "creating";
        state.record.error = null;
        publish();
        if (!(await createWorktree(state))) return;
      }
      await startSession(state);
    } catch (error) {
      fail(
        state,
        errorOf("session-failed", error instanceof Error ? error.message : String(error)),
      );
    } finally {
      state.running = false;
    }
  }

  function findByCommand(commandId: string): CreationState | undefined {
    return [...creations.values()].find((state) => state.envelope.commandId === commandId);
  }

  function begin(state: CreationState): StartManagedWorktreeCreationResult {
    creations.set(state.record.id, state);
    publish();
    void run(state);
    return { ok: true, creationId: state.record.id };
  }

  async function supports(target: ManagedWorktreeWorkspace): Promise<boolean> {
    if (!ports.isLocalHost || target.workspaceIdentity?.trim()) return false;
    return await ports.agent.supportsWorktreeCwd(target);
  }

  function assertFailed(state: CreationState): void {
    if (state.record.phase !== "failed" || state.running)
      throw new Error("worktree.creation-not-failed");
  }

  /**
   * The same commandId starts a creation only once (section 10): register synchronously before the first await, and concurrent replays reuse the same result.
   * Reason for the fix: the creation record was once registered after several awaits following the idempotent lookup, and a concurrent replay would build a second worktree.
   * Deduplication is needed only inside this Host: a machine has only one local Host, and the renderer's commands are sent only to it (docs/git/worktree.md section 8.3).
   */
  const pendingStarts = new Map<string, Promise<StartManagedWorktreeCreationResult>>();
  function startOnce(
    commandId: string,
    start: () => Promise<StartManagedWorktreeCreationResult>,
  ): Promise<StartManagedWorktreeCreationResult> {
    const existing = findByCommand(commandId);
    if (existing) return Promise.resolve({ ok: true, creationId: existing.record.id });
    const pending = pendingStarts.get(commandId);
    if (pending) return pending;
    const started = start().finally(() => pendingStarts.delete(commandId));
    pendingStarts.set(commandId, started);
    return started;
  }

  async function startNewTaskNow(
    params: Parameters<IManagedWorktreeService["startNewTask"]>[0],
  ): Promise<StartManagedWorktreeCreationResult> {
    if (params.workspaceIdentity?.trim()) return { ok: false, error: errorOf("local-only") };
    const { envelope } = params;
    const payload = envelope.payload as { firstInput?: { text?: unknown } } | null;
    if (envelope.type !== "createSession" || !payload?.firstInput)
      throw new Error("worktree.invalid-command");
    const project = await requireProject(params.projectId);
    // A worktree is checked out only from the project's main directory (section 3.2); any other directory means the draft and the project are inconsistent.
    const primary = project.roots.find((root) => root.isPrimary)?.rootPath;
    if (!primary || !isSamePath(primary, params.workspacePath))
      throw new Error("worktree.not-primary-root");
    if (!(await supports(params))) return { ok: false, error: errorOf("unsupported-agent") };
    return begin({
      record: {
        id: randomUUID(),
        kind: "new-task",
        projectId: params.projectId,
        workspacePath: params.workspacePath,
        phase: "creating",
        ref: params.ref,
        worktreePath: null,
        output: "",
        error: null,
        promptText: typeof payload.firstInput.text === "string" ? payload.firstInput.text : "",
        parentSessionId: null,
        createdAt: now(),
      },
      envelope,
      sourcePath: params.workspacePath,
      created: null,
      sessionId: sessionIdOf(envelope) ?? `${SESSION_ID_PREFIX}${randomUUID()}`,
      sentCommand: null,
      commandId: envelope.commandId,
      localMode: false,
      running: false,
    });
  }

  async function forkToWorktreeNow(
    params: Parameters<IManagedWorktreeService["forkToWorktree"]>[0],
  ): Promise<StartManagedWorktreeCreationResult> {
    if (!ports.isLocalHost || params.workspaceIdentity?.trim())
      return { ok: false, error: errorOf("local-only") };
    const { envelope } = params;
    if (envelope.type !== "forkAssistant" || !envelope.sessionId)
      throw new Error("worktree.invalid-command");
    if (!(await supports(params))) return { ok: false, error: errorOf("unsupported-agent") };
    // The parent task's cwd and project are taken from tasks-index (the UI's input is not trusted).
    const parent = (await ports.repository()).resolveSessionDirectories({
      workspacePath: params.workspacePath,
      taskId: envelope.sessionId,
    });
    if (!parent.projectId) throw new Error("worktree.requires-project");
    return begin({
      record: {
        id: randomUUID(),
        kind: "fork",
        projectId: parent.projectId,
        workspacePath: params.workspacePath,
        phase: "creating",
        ref: null,
        worktreePath: null,
        output: "",
        error: null,
        promptText: null,
        parentSessionId: envelope.sessionId,
        createdAt: now(),
      },
      envelope,
      // The worktree is checked out from the parent task's cwd (the parent task itself may be in another worktree).
      sourcePath: parent.cwd ?? parent.workspacePath,
      created: null,
      sessionId: `${SESSION_ID_PREFIX}${randomUUID()}`,
      sentCommand: null,
      commandId: envelope.commandId,
      localMode: false,
      running: false,
    });
  }

  return {
    startNewTask: (params) => startOnce(params.envelope.commandId, () => startNewTaskNow(params)),

    forkToWorktree: (params) =>
      startOnce(params.envelope.commandId, () => forkToWorktreeNow(params)),

    async retryCreation({ creationId }) {
      const state = requireState(creationId);
      assertFailed(state);
      // Before resending confirm the previous command: if executed, open directly; if confirmed not executed, switch to a new command ID (section 3.5).
      state.running = true;
      try {
        if (await resolvePreviousAttempt(state)) return;
      } finally {
        state.running = false;
      }
      // In project main directory mode, what is retried is the main directory send, and no worktree is created again.
      if (!state.localMode) {
        await run(state);
        return;
      }
      state.running = true;
      try {
        await sendLocal(state);
      } catch (error) {
        fail(
          state,
          errorOf("session-failed", error instanceof Error ? error.message : String(error)),
        );
      } finally {
        state.running = false;
      }
    },

    async continueWithoutWorktree({ creationId }) {
      const state = requireState(creationId);
      assertFailed(state);
      if (state.record.kind !== "new-task") throw new Error("worktree.invalid-command");
      state.running = true;
      try {
        // When the session was actually already created, the first message must not be sent again (section 3.5).
        if (await resolvePreviousAttempt(state)) return;
        if (!(await discardWorktree(state))) {
          settleStarted(state, state.sessionId);
          return;
        }
        // Switch to project main directory mode: switch to a new session ID (the old ID's reservation points to the worktree cwd) and command ID.
        // Reason for the fix: a new ID was once generated every time and not written back to state.sessionId, and later abandon and retry acted on the old ID.
        if (!state.localMode) {
          state.localMode = true;
          state.sessionId = `${SESSION_ID_PREFIX}${randomUUID()}`;
          state.commandId = randomUUID();
        }
        await sendLocal(state);
      } catch (error) {
        // An operation rejected (cannot confirm, worktree in use, unloading sessions failed) is not a startup failure: it is thrown as is to the caller,
        // who prompts by each reason, and the record keeps its original failed state.
        if (error instanceof Error && REJECTED_ACTION_ERRORS.has(error.message)) throw error;
        fail(
          state,
          errorOf("session-failed", error instanceof Error ? error.message : String(error)),
        );
      } finally {
        state.running = false;
      }
    },

    async dismissCreation({ creationId }) {
      const state = requireState(creationId);
      assertFailed(state);
      state.running = true;
      try {
        if (await resolvePreviousAttempt(state)) return;
        if (!(await discardWorktree(state))) {
          settleStarted(state, state.sessionId);
          return;
        }
      } finally {
        state.running = false;
      }
      settle(state, {
        creationId,
        outcome: "dismissed",
        workspacePath: state.record.workspacePath,
        promptText: state.record.promptText,
      });
    },

    async listCreations() {
      return ports.isLocalHost ? snapshot() : [];
    },

    onDidChangeCreations: changeEmitter.event,
    onDidSettleCreation: settleEmitter.event,

    async listWorktrees(params) {
      const project = await requireProject(params.projectId);
      const repository = await ports.repository();
      const groups = new Map<string, ManagedWorktreeGroup>();
      const owned = [...creations.values()]
        .map((state) => state.record.worktreePath)
        .filter((path): path is string => Boolean(path));
      // A project may have several roots belonging to the same repository; deduplicate by source repository, listing each repository only once.
      for (const root of project.roots) {
        const listed = await ports.git.list({ sourcePath: root.rootPath }).catch(() => null);
        if (!listed?.sourceRoot || groups.has(listed.sourceRoot)) continue;
        groups.set(listed.sourceRoot, {
          sourceRoot: listed.sourceRoot,
          worktrees: listed.worktrees.map((worktree) => ({
            ...worktree,
            creating: owned.some((path) => isSamePath(path, worktree.path)),
            tasks: repository
              .listTasksByWorktree({ worktreeRoot: worktree.path })
              .map(({ taskId, workspacePath, workspaceIdentity, title, archived }) => ({
                taskId,
                workspacePath,
                ...(workspaceIdentity ? { workspaceIdentity } : {}),
                title,
                archived,
              })),
          })),
        });
      }
      return { groups: [...groups.values()] };
    },

    removeWorktree: (params) => removal.removeWorktree(params),

    async pruneWorktrees(params) {
      const project = await requireProject(params.projectId);
      if (!project.roots.some((root) => isPathInside(params.sourceRoot, root.rootPath)))
        throw new Error("worktree.not-managed");
      await ports.git.prune({ sourcePath: params.sourceRoot });
    },

    async listStartRefs(params) {
      const project = await requireProject(params.projectId);
      const primary = project.roots.find((root) => root.isPrimary)?.rootPath;
      return primary ? await ports.git.listStartRefs({ sourcePath: primary }) : null;
    },

    async isWorktreeAvailable(params) {
      if (!ports.isLocalHost) return true;
      return (await ports.git.resolveManagedWorktree(params.worktreeRoot)) !== null;
    },

    async supportsWorktreeCwd(params) {
      return await supports(params);
    },
  };
}
