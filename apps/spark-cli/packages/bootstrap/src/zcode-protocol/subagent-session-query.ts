import { Buffer } from "node:buffer";
import {
  createSessionId,
  SessionEventType,
  selectActiveConversationBranch,
  type BackgroundTaskInfo,
  type MessageWithParts,
  type SessionEvent,
  type SessionInfo,
  type SessionProjection,
  type ToolPart,
  STREAM_RECOVERY_DISCARDED_ERROR_NAME,
} from "@spark/contracts";
import {
  hasStructuredSubagentFacts,
  readLegacySubagentRunMetadata,
  readSubagentRunMetadata,
  type SubagentRunMetadata,
} from "@spark/core";
import type { SparkSessionEndedSubagent, SparkSessionRunningSubagent } from "@spark/shared";

const SUBAGENT_TOOL_NAMES = new Set(["Agent", "Task", "subagent"]);
const CANCELLATION_PATTERN = /abort|cancel|interrupt|stop/i;
const BACKGROUND_LAUNCH_ACK_PREFIX = "Async agent launched successfully.";

interface SubagentCandidate {
  parentMessageIds?: string[];
  agentId?: string;
  childSessionId: string;
  /** The parent tool part records a background launch (part.metadata.background; an old part is a launch ACK prefix): its completed only means "launched", not the child final state. */
  launchAcknowledged: boolean;
  /** The parent tool part has none of the structured facts added this time (written before the upgrade); read the launch ACK text the original way. */
  legacyReceipt: boolean;
  /** The output file settled at background launch (part.metadata.outputFile; an old part takes the launch ACK output_file; metadata.json is in the same directory). */
  outputFile?: string;
  output: Record<string, unknown> | null;
  part: ToolPart;
  subagentType: string;
  summary?: string;
  startedAt?: number;
  stoppedAt?: number;
  stoppedStatus?: "success" | "failed" | "cancelled";
  title: string;
}

interface SubagentEventRelation {
  agentId?: string;
  childSessionId?: string;
  description?: string;
  startedAt?: number;
  stoppedAt?: number;
  stoppedStatus?: "success" | "failed" | "cancelled";
  subagentType?: string;
  summary?: string;
}

export interface SessionSubagentProjection {
  revision: number;
  running: SparkSessionRunningSubagent[];
  ended: SparkSessionEndedSubagent[];
}

export interface ProjectSessionSubagentsInput {
  revision: number;
  parentSession: SessionInfo;
  messages: readonly MessageWithParts[];
  childSessionsById: ReadonlyMap<string, SessionInfo>;
  childMessagesById: ReadonlyMap<string, readonly MessageWithParts[]>;
  childProjectionsById: ReadonlyMap<string, SessionProjection>;
  parentProjection?: SessionProjection;
  parentEvents?: readonly SessionEvent[];
  /**
   * The boot time of the current runtime process (`performance.timeOrigin`). Given, an Agent started before this process and with no
   * live fact in this process is judged a leftover of the previous runtime generation, no longer counted running. Absent, this judgment is skipped.
   */
  runtimeStartedAt?: number;
  /**
   * The metadata.json of previous-runtime leftover candidates (by childSessionId), pre-read by the async layer with
   * `loadPreviousRuntimeRunMetadata`. It is the only final state surviving across processes: the new process cannot read the old-process in-memory
   * SubagentStopped, and Agents uniformly stopped at a clean shutdown can only be recognized as stopped from here.
   */
  previousRuntimeRunMetadata?: ReadonlyMap<string, SubagentRunMetadata>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function stringField(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = nonEmptyString(source[key]);
    if (value) return value;
  }
  return undefined;
}

function parseJsonObject(value: string | undefined): Record<string, unknown> | null {
  if (!value) return null;
  try {
    return asRecord(JSON.parse(value) as unknown);
  } catch {
    return null;
  }
}

// Only for old parts without structured facts: exactly the same reading as before the part.metadata facts were introduced.
function agentIdFromLaunchAcknowledgement(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return nonEmptyString(value.match(/(?:^|\n)agentId:\s*([^\s(]+)/)?.[1]);
}

function contentBlocksToText(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  const text = value
    .map((block) => nonEmptyString(asRecord(block).text))
    .filter((item): item is string => Boolean(item))
    .join("\n\n");
  return text || undefined;
}

function subagentEventRelations(
  events: readonly SessionEvent[] | undefined,
): ReadonlyMap<string, SubagentEventRelation> {
  const relations = new Map<string, SubagentEventRelation>();
  for (const event of events ?? []) {
    if (
      event.type !== SessionEventType.SubagentSpawned &&
      event.type !== SessionEventType.SubagentStopped
    ) {
      continue;
    }
    const payload = asRecord(event.payload);
    const parentToolCallId = stringField(payload, "parentToolCallId");
    if (!parentToolCallId) continue;
    const current = relations.get(parentToolCallId) ?? {};
    if (event.type === SessionEventType.SubagentSpawned) {
      relations.set(parentToolCallId, {
        ...current,
        agentId: stringField(payload, "agentId") ?? current.agentId,
        childSessionId: stringField(payload, "childSessionId") ?? current.childSessionId,
        description: stringField(payload, "description", "prompt") ?? current.description,
        startedAt: event.timestamp.getTime(),
        subagentType: stringField(payload, "agentType") ?? current.subagentType,
      });
      continue;
    }
    const status = stringField(payload, "status");
    relations.set(parentToolCallId, {
      ...current,
      agentId: stringField(payload, "agentId") ?? current.agentId,
      childSessionId: stringField(payload, "childSessionId") ?? current.childSessionId,
      stoppedAt: event.timestamp.getTime(),
      stoppedStatus:
        status === "cancelled" || status === "stopped"
          ? "cancelled"
          : status === "failed" || status === "error"
            ? "failed"
            : "success",
      summary:
        stringField(payload, "summaryText", "result", "error", "description") ?? current.summary,
    });
  }
  return relations;
}

function activeBranchMessages(
  session: SessionInfo,
  messages: readonly MessageWithParts[],
): MessageWithParts[] {
  return selectActiveConversationBranch(messages, {
    branchCutAfterMessageId: session.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session.revert?.createdMessageID,
    rewindKeptMessageIds: session.revert?.keptMessageIDs,
    rewindTargetMessageId: session.revert?.targetMessageID,
  });
}

function candidateFromToolPart(
  part: ToolPart,
  relation?: SubagentEventRelation,
): SubagentCandidate | null {
  if (!SUBAGENT_TOOL_NAMES.has(part.tool)) return null;
  const completedOutput =
    part.state.status === "completed" ? nonEmptyString(part.state.output) : undefined;
  const output = parseJsonObject(completedOutput);
  const input = asRecord(part.state.input);
  const stateMetadata = "metadata" in part.state ? asRecord(part.state.metadata) : {};
  const metadata = { ...asRecord(part.metadata), ...stateMetadata };
  // Fix reason (2026-11-10): background launch was judged by the launch-receipt prefix, agentId and output_file taken from the receipt text by regex;
  // the text format changes, overlong gets truncated, and a parent agent without Read / Bash gets no output_file line in the receipt. Settlement now writes identity and background
  // launch facts into part.metadata (agentId / childSessionId / outputFile together, plus background for background), and those are read first.
  // Fix reason (2026-11-11, !3624 review CR-01): old parts written before the upgrade lack these fields, and reading only structured fields
  // no longer lists old Agents in the child session directory; without these fields, read the receipt text by the original logic, exactly as before.
  const legacyReceipt = !hasStructuredSubagentFacts(part.metadata);
  const agentId = legacyReceipt
    ? (stringField(output ?? {}, "agentId") ??
      agentIdFromLaunchAcknowledgement(completedOutput) ??
      stringField(metadata, "agentId") ??
      relation?.agentId)
    : (stringField(metadata, "agentId") ??
      stringField(output ?? {}, "agentId") ??
      relation?.agentId);
  const childSessionId =
    stringField(output ?? {}, "childSessionId") ??
    stringField(metadata, "childSessionId") ??
    relation?.childSessionId ??
    (agentId ? createSessionId(`subagent_${agentId}`) : undefined);
  if (!childSessionId) return null;
  const title =
    stringField(output ?? {}, "description") ??
    stringField(input, "description") ??
    stringField(metadata, "description") ??
    relation?.description ??
    stringField(input, "prompt") ??
    "Subagent";
  const launchAcknowledged = legacyReceipt
    ? completedOutput?.startsWith(BACKGROUND_LAUNCH_ACK_PREFIX) === true
    : part.state.status === "completed" && metadata.background === true;
  const outputFile = !launchAcknowledged
    ? undefined
    : legacyReceipt
      ? // Taken to the end of the line: a Windows user directory may contain spaces.
        nonEmptyString(completedOutput?.match(/(?:^|\n)output_file:[ \t]*([^\r\n]+)/)?.[1]?.trim())
      : stringField(metadata, "outputFile");
  return {
    childSessionId,
    launchAcknowledged,
    legacyReceipt,
    ...(outputFile ? { outputFile } : {}),
    part,
    output,
    agentId: agentId ?? part.callID,
    subagentType:
      stringField(output ?? {}, "agentType") ??
      stringField(metadata, "agentType") ??
      relation?.subagentType ??
      stringField(input, "subagent_type", "agent", "agentType") ??
      "subagent",
    title,
    summary:
      contentBlocksToText(output?.content) ??
      stringField(output ?? {}, "result", "summary") ??
      (part.state.status === "error" ? nonEmptyString(part.state.error) : undefined) ??
      relation?.summary,
    ...(relation?.startedAt !== undefined ? { startedAt: relation.startedAt } : {}),
    ...(relation?.stoppedAt !== undefined ? { stoppedAt: relation.stoppedAt } : {}),
    ...(relation?.stoppedStatus ? { stoppedStatus: relation.stoppedStatus } : {}),
  };
}

function collectCandidates(
  session: SessionInfo,
  messages: readonly MessageWithParts[],
  parentEvents?: readonly SessionEvent[],
): SubagentCandidate[] {
  const candidates = new Map<string, SubagentCandidate>();
  const relations = subagentEventRelations(parentEvents);
  for (const message of activeBranchMessages(session, messages)) {
    for (const part of message.parts) {
      if (part.type !== "tool") continue;
      const candidate = candidateFromToolPart(part, relations.get(part.callID));
      if (candidate) {
        const previous = candidates.get(candidate.childSessionId);
        candidates.set(candidate.childSessionId, {
          ...candidate,
          parentMessageIds: [
            ...new Set([...(previous?.parentMessageIds ?? []), String(message.info.id)]),
          ],
        });
      }
    }
  }
  return [...candidates.values()];
}

/** Shares parsing and active-branch filtering with identity candidates; the existence of a projection row must not substitute for the persistent source. */
export function collectSubagentParentMessageIds(
  session: SessionInfo,
  messages: readonly MessageWithParts[],
  parentEvents?: readonly SessionEvent[],
): Record<string, string[]> {
  return Object.fromEntries(
    collectCandidates(session, messages, parentEvents).map((candidate) => [
      candidate.childSessionId,
      candidate.parentMessageIds ?? [],
    ]),
  );
}

export function collectSubagentChildSessionIds(
  session: SessionInfo,
  messages: readonly MessageWithParts[],
  parentEvents?: readonly SessionEvent[],
): string[] {
  return collectCandidates(session, messages, parentEvents).map(
    (candidate) => candidate.childSessionId,
  );
}

function lastChildOutcome(messages: readonly MessageWithParts[] | undefined): {
  endedAt?: number;
  status?: "success" | "failed" | "cancelled";
  summary?: string;
} {
  if (!messages || messages.length === 0) return {};
  const assistantMessages = messages.filter((message) => message.info.role === "assistant");
  const last = assistantMessages.at(-1);
  if (!last || last.info.role !== "assistant") return {};
  // A half assistant voided by stream recovery lands on disk with an error, but the child session resends from the anchor
  // right after; it being last only means recovery is still running or the process has exited - neither is a "child session failed" final state.
  if (last.info.error && last.info.error.name === STREAM_RECOVERY_DISCARDED_ERROR_NAME) {
    return {};
  }
  const text = last.parts
    .flatMap((part) => (part.type === "text" && part.ignored !== true ? [part.text.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
  const errorName = last.info.error?.name;
  const errorSummary = last.info.error
    ? (stringField(last.info.error.data ?? {}, "message", "error", "detail") ?? errorName)
    : undefined;
  const hasToolRound = last.parts.some((part) => part.type === "tool");
  return {
    ...(last.info.time.completed ? { endedAt: last.info.time.completed } : {}),
    ...(text || errorSummary ? { summary: text || errorSummary } : {}),
    ...(errorName
      ? { status: CANCELLATION_PATTERN.test(errorName) ? "cancelled" : "failed" }
      : // Bug root cause: after the assistant fires a tool call, that model step also writes completed/finish;
        // but the child session is still executing tools like Bash, so "this round ended" must not be taken as "the child session final state".
        // Only a final assistant message without tool parts can provide a success outcome.
        !hasToolRound && (last.info.time.completed || last.info.finish)
        ? { status: "success" }
        : {}),
  };
}

function findBackgroundTask(
  projection: SessionProjection | undefined,
  candidate: SubagentCandidate,
): BackgroundTaskInfo | undefined {
  return projection?.backgroundTasks.find(
    (task) =>
      task.taskKind === "subagent" &&
      (task.childSessionId === candidate.childSessionId ||
        task.toolCallId === candidate.part.callID ||
        task.taskId === candidate.agentId),
  );
}

/**
 * Agents started by the previous runtime process and never active again afterwards. A child runs only in the process that started it; after the process exits
 * (crashed, killed) it cannot still be running; the new process registry is empty, and the persisted launch ACK / running part
 * is never rewritten, so the old logic showed them as running forever (the stop button finding no target either).
 * An Agent resumed by SendMessage in this process carries this processs spawn event, with startedAt later than process boot;
 * a child session still updated after this process booted (another process running it) is likewise not judged a leftover.
 */
function candidateLaunchedAt(candidate: SubagentCandidate): number | undefined {
  return (
    candidate.startedAt ??
    ("time" in candidate.part.state ? candidate.part.state.time.start : undefined)
  );
}

function isFromPreviousRuntime(input: {
  candidate: SubagentCandidate;
  childSession: SessionInfo;
  runtimeStartedAt?: number;
}): boolean {
  if (input.runtimeStartedAt === undefined) return false;
  const launchedAt = candidateLaunchedAt(input.candidate);
  return (
    launchedAt !== undefined &&
    launchedAt < input.runtimeStartedAt &&
    input.childSession.time.updated < input.runtimeStartedAt
  );
}

function runningStatus(input: {
  background?: BackgroundTaskInfo;
  candidate: SubagentCandidate;
  childOutcome: ReturnType<typeof lastChildOutcome>;
  childProjection?: SessionProjection;
  fromPreviousRuntime: boolean;
  parentProjection?: SessionProjection;
}): SparkSessionRunningSubagent["status"] | undefined {
  if (input.background?.status === "running") {
    return input.background.blocked ? "blocked" : "running";
  }
  if (input.childProjection?.status === "waiting") return "waiting";
  if (input.childProjection?.status === "running") return "running";
  // An async Agent parent tool part is marked completed right after the launch ACK,
  // and a partial parent projection can temporarily lack a still-running background task. Judging only by the
  // tool part then misjudges the child as ended and clears the V4 running row at cold seed.
  // While the child has no final output and the spawn relation has no stop, the background-launch fact itself
  // is a resumable running fact; the real final state still prefers background/child projection/outcome.
  // Fix reason: this used to read run_in_background === true of the raw input. Once Agents always run in background, the input has no
  // such field, and a running background subagent was judged ended at cold-start seeding; now the structured background-launch fact is read.
  // A known and accepted boundary: in the millisecond window before the launch receipt returns, launchAcknowledged is still false, handed to the
  // parent projection below; the old logic would judge even a failed launch as running in this window.
  if (
    input.candidate.launchAcknowledged &&
    input.background === undefined &&
    input.childProjection === undefined &&
    input.candidate.stoppedStatus === undefined &&
    input.childOutcome.status === undefined &&
    !input.fromPreviousRuntime
  ) {
    return "running";
  }
  if (
    input.parentProjection?.activeToolCalls.some(
      (tool) =>
        tool.toolCallId === input.candidate.part.callID &&
        (tool.status === "pending" || tool.status === "running"),
    )
  ) {
    return "running";
  }
  return input.parentProjection &&
    !input.fromPreviousRuntime &&
    (input.candidate.part.state.status === "pending" ||
      input.candidate.part.state.status === "running")
    ? "running"
    : undefined;
}

function terminalBackgroundStatus(
  task: BackgroundTaskInfo | undefined,
): SparkSessionEndedSubagent["status"] | undefined {
  switch (task?.status) {
    case "completed":
      return "success";
    case "cancelled":
      return "cancelled";
    case "failed":
    case "timed_out":
    case "spawn_error":
      return "failed";
    case "lost":
      return "lost";
    default:
      return undefined;
  }
}

/** The metadata.json final state maps onto the subagent directory state; running is not a final state (an old process exited parked there). */
function runMetadataEndedStatus(
  metadata: SubagentRunMetadata | undefined,
): SparkSessionEndedSubagent["status"] | undefined {
  switch (metadata?.status) {
    case "completed":
      return "success";
    case "failed":
      return "failed";
    case "stopped":
      return "cancelled";
    default:
      return undefined;
  }
}

function endedStatus(input: {
  background?: BackgroundTaskInfo;
  candidate: SubagentCandidate;
  childOutcome: ReturnType<typeof lastChildOutcome>;
  childProjection?: SessionProjection;
  fromPreviousRuntime: boolean;
  runMetadata?: SubagentRunMetadata;
}): SparkSessionEndedSubagent["status"] {
  const backgroundStatus = terminalBackgroundStatus(input.background);
  if (backgroundStatus) return backgroundStatus;
  if (input.childProjection?.status === "error") return "failed";
  if (input.childProjection?.status === "completed") return "success";
  if (input.candidate.part.state.status === "error") {
    return CANCELLATION_PATTERN.test(input.candidate.part.state.error) ? "cancelled" : "failed";
  }
  if (input.candidate.stoppedStatus) return input.candidate.stoppedStatus;
  // A final state written by the previous process (uniform stop at clean shutdown, failure, completion) survives across processes only in metadata.json,
  // the same fact source as the resume-time reconciliation (!3562 review round 2 CR-01).
  const metadataStatus = input.fromPreviousRuntime
    ? runMetadataEndedStatus(input.runMetadata)
    : undefined;
  if (metadataStatus) return metadataStatus;
  // The previous process exited without writing a final state: a background Agent launch ACK is also completed and cannot judge success by it.
  // Placed after the known final states (child projection, tool error, SubagentStopped, metadata.json), backfilling only the "no final state
  // at all" case without overriding them (!3562 review SG-01).
  if (input.fromPreviousRuntime && input.childOutcome.status === undefined) return "lost";
  const outputStatus = stringField(input.candidate.output ?? {}, "status");
  if (outputStatus === "cancelled" || outputStatus === "stopped") return "cancelled";
  if (outputStatus === "failed" || outputStatus === "error") return "failed";
  // A background-launch record (part.metadata.background; an old part is a plain-text launch ACK) is synonymous with the structured async_launched: completed only means launched; the final state comes from the child.
  // Fix reason: success used to be judged by the tool part completed, and a cold query showed an already-failed background Agent as succeeded.
  if (outputStatus === "async_launched" || input.candidate.launchAcknowledged) {
    return input.childOutcome.status ?? "lost";
  }
  if (input.candidate.part.state.status === "completed") return "success";
  return input.childOutcome.status ?? "lost";
}

function startedAt(
  candidate: SubagentCandidate,
  background?: BackgroundTaskInfo,
): number | undefined {
  if (background?.startedAt) return background.startedAt.getTime();
  if (candidate.startedAt !== undefined) return candidate.startedAt;
  return "time" in candidate.part.state ? candidate.part.state.time.start : undefined;
}

/**
 * Pre-read metadata.json for background Agents possibly leftover from the previous runtime (background launch earlier than this process boot),
 * handed to `projectSessionSubagents` as `previousRuntimeRunMetadata`. The path uses the outputFile recorded on the part at launch:
 * unaffected by storage config changes afterwards. An old part without structured facts walks the original logic: first the launch ACK
 * output_file, else the runner directory layout `<outputRootDir>/<parent session>/<agentId>`; `outputRootDir`
 * is resolved only when needed. Unreadable ones are left out of the result, and the projection judges by the original criteria.
 */
export async function loadPreviousRuntimeRunMetadata(input: {
  parentSession: SessionInfo;
  messages: readonly MessageWithParts[];
  parentEvents?: readonly SessionEvent[];
  runtimeStartedAt: number;
  resolveOutputRootDir?: () => string | undefined;
}): Promise<Map<string, SubagentRunMetadata>> {
  const result = new Map<string, SubagentRunMetadata>();
  const launches = collectCandidates(
    input.parentSession,
    input.messages,
    input.parentEvents,
  ).filter((candidate) => {
    const launchedAt = candidateLaunchedAt(candidate);
    return (
      candidate.launchAcknowledged &&
      candidate.agentId !== undefined &&
      launchedAt !== undefined &&
      launchedAt < input.runtimeStartedAt
    );
  });
  let outputRootDir: string | undefined;
  let outputRootResolved = false;
  await Promise.all(
    launches.map(async (candidate) => {
      if (!candidate.legacyReceipt) {
        if (!candidate.outputFile) return;
        const metadata = await readSubagentRunMetadata({
          agentId: candidate.agentId!,
          outputFile: candidate.outputFile,
        });
        if (metadata) result.set(candidate.childSessionId, metadata);
        return;
      }
      if (!candidate.outputFile && !outputRootResolved) {
        outputRootResolved = true;
        outputRootDir = input.resolveOutputRootDir?.();
      }
      if (!candidate.outputFile && !outputRootDir) return;
      const metadata = await readLegacySubagentRunMetadata({
        agentId: candidate.agentId!,
        ...(candidate.outputFile ? { outputFile: candidate.outputFile } : {}),
        ...(outputRootDir ? { outputRootDir } : {}),
        parentSessionId: input.parentSession.id,
      });
      if (metadata) result.set(candidate.childSessionId, metadata);
    }),
  );
  return result;
}

export function projectSessionSubagents(
  input: ProjectSessionSubagentsInput,
): SessionSubagentProjection {
  const running: SparkSessionRunningSubagent[] = [];
  const ended: SparkSessionEndedSubagent[] = [];
  for (const candidate of collectCandidates(
    input.parentSession,
    input.messages,
    input.parentEvents,
  )) {
    const childSession = input.childSessionsById.get(candidate.childSessionId);
    if (!childSession || childSession.taskType !== "subagent_child") continue;
    const childProjection = input.childProjectionsById.get(candidate.childSessionId);
    const background = findBackgroundTask(input.parentProjection, candidate);
    const childOutcome = lastChildOutcome(input.childMessagesById.get(candidate.childSessionId));
    const fromPreviousRuntime = isFromPreviousRuntime({
      candidate,
      childSession,
      runtimeStartedAt: input.runtimeStartedAt,
    });
    const liveStatus = runningStatus({
      background,
      candidate,
      childOutcome,
      childProjection,
      fromPreviousRuntime,
      parentProjection: input.parentProjection,
    });
    const common = {
      childSessionId: candidate.childSessionId,
      ...(candidate.agentId ? { agentId: candidate.agentId } : {}),
      toolCallId: candidate.part.callID,
      subagentType: candidate.subagentType,
      title: candidate.title,
      ...(startedAt(candidate, background) !== undefined
        ? { startedAt: startedAt(candidate, background) }
        : {}),
    };
    if (liveStatus) {
      running.push({ ...common, status: liveStatus });
      continue;
    }
    const stateEndedAt =
      "time" in candidate.part.state && "end" in candidate.part.state.time
        ? candidate.part.state.time.end
        : undefined;
    const runMetadata = input.previousRuntimeRunMetadata?.get(candidate.childSessionId);
    const persistedStatus = endedStatus({
      background,
      candidate,
      childOutcome,
      childProjection,
      fromPreviousRuntime,
      runMetadata,
    });
    // A first foreground Agent tool end is earlier than the child final state after SendMessage resumed it;
    // a cold query must take the newer persisted result, or a clear time would wrongly filter newer results.
    const resumedOutcome =
      !candidate.launchAcknowledged &&
      fromPreviousRuntime &&
      childOutcome.status !== undefined &&
      (childOutcome.endedAt ?? 0) > (stateEndedAt ?? 0)
        ? childOutcome
        : undefined;
    const status = resumedOutcome?.status ?? persistedStatus;
    const summary = resumedOutcome?.summary ?? candidate.summary ?? childOutcome.summary;
    const metadataEndedAt =
      fromPreviousRuntime && runMetadataEndedStatus(runMetadata) === status
        ? runMetadata?.completedAt
        : undefined;
    ended.push({
      ...common,
      status,
      ...(summary ? { summary } : {}),
      endedAt:
        // A leftover Agent froze at the last write before the old process exited; the launch ACK time is not its end time.
        (fromPreviousRuntime && status === "lost"
          ? (childOutcome.endedAt ?? childSession.time.updated)
          : undefined) ??
        metadataEndedAt ??
        resumedOutcome?.endedAt ??
        background?.completedAt?.getTime() ??
        candidate.stoppedAt ??
        stateEndedAt ??
        childOutcome.endedAt ??
        childSession.time.updated,
    });
  }
  running.sort(
    (left, right) =>
      (right.startedAt ?? 0) - (left.startedAt ?? 0) ||
      right.childSessionId.localeCompare(left.childSessionId),
  );
  ended.sort(
    (left, right) =>
      (right.endedAt ?? 0) - (left.endedAt ?? 0) ||
      right.childSessionId.localeCompare(left.childSessionId),
  );
  return { revision: input.revision, running, ended };
}

function encodeCursor(item: SparkSessionEndedSubagent): string {
  return Buffer.from(
    JSON.stringify({ childSessionId: item.childSessionId, endedAt: item.endedAt ?? 0 }),
  ).toString("base64url");
}

function decodeCursor(cursor: string | undefined): {
  childSessionId: string;
  endedAt: number;
} | null {
  if (!cursor) return null;
  try {
    const value = asRecord(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown,
    );
    const childSessionId = nonEmptyString(value.childSessionId);
    const endedAt = value.endedAt;
    return childSessionId && typeof endedAt === "number" ? { childSessionId, endedAt } : null;
  } catch {
    return null;
  }
}

export function paginateEndedSubagents(
  ended: readonly SparkSessionEndedSubagent[],
  options: { cursor?: string; limit: number },
): { items: SparkSessionEndedSubagent[]; nextCursor?: string } {
  const cursor = decodeCursor(options.cursor);
  const start = cursor
    ? ended.findIndex(
        (item) =>
          (item.endedAt ?? 0) < cursor.endedAt ||
          ((item.endedAt ?? 0) === cursor.endedAt &&
            item.childSessionId.localeCompare(cursor.childSessionId) < 0),
      )
    : 0;
  if (start < 0) return { items: [] };
  const items = ended.slice(start, start + options.limit);
  const last = items.at(-1);
  return {
    items,
    ...(last && start + items.length < ended.length ? { nextCursor: encodeCursor(last) } : {}),
  };
}
