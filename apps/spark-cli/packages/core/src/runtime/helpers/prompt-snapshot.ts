// ============================================================
// Main-session prompt snapshot (docs/design/v2/loop/prompt-snapshot.md)
// ============================================================
// Records the system the main session sent; later requests send by the record, so the system bytes are unchanged across cold recovery and upgrades.
// Tools are not recorded: MCP tools can change mid-session, and each request sends by the current registry.
// Stored as session_entry (one row per session, overwritten); runtime.promptSnapshot is the in-memory copy,
// undefined means no snapshot yet, null means compaction cleared it.

import { SESSION_ENTRY_PROMPT_SNAPSHOT, type ModelInputMessage } from "@spark/contracts";
import {
  countContextPrefixMessages,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { traceContextToLogContext, type Model, type TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { querySourceForTask } from "../methods/turn-model-step-usage.js";

type ModelIdentity = Pick<Model, "providerId" | "modelId">;

export interface PromptSnapshot {
  model: { providerId: string; modelId: string };
  system: ModelInputMessage[];
}

/** Only a main session with a session store uses the snapshot; child agents and workflow actors do not.*/
export function usesPromptSnapshot(runtime: AgentRuntimeInternal): boolean {
  return (
    Boolean(runtime.sessionStore) && querySourceForTask(runtime.config.taskType) === "main_turn"
  );
}

/** Returns the snapshot when the request model matches the snapshot model (only provider and model id are compared).*/
export function promptSnapshotFor(
  runtime: AgentRuntimeInternal,
  model: ModelIdentity | undefined,
): PromptSnapshot | undefined {
  const snapshot = runtime.promptSnapshot;
  if (!snapshot || !model || !usesPromptSnapshot(runtime)) return undefined;
  return snapshot.model.providerId === model.providerId && snapshot.model.modelId === model.modelId
    ? snapshot
    : undefined;
}

/** Read the snapshot when restoring a session; a failed read or invalid data is treated as no snapshot and never blocks recovery.*/
export async function loadPromptSnapshot(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<void> {
  runtime.promptSnapshot = undefined;
  if (!usesPromptSnapshot(runtime)) return;
  try {
    const entries = await runtime.sessionStore?.sessionEntries?.({
      sessionID: runtime.sessionId,
      type: SESSION_ENTRY_PROMPT_SNAPSHOT,
    });
    runtime.promptSnapshot = parsePromptSnapshot(entries?.at(-1)?.data);
  } catch (error) {
    runtime.logger?.warn("Prompt snapshot read failed", {
      ...traceContextToLogContext(traceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "prompt_snapshot.read_failed",
    });
  }
}

/**
 * Called after main-loop request preparation: when no usable snapshot exists and the request uses the session model (not a fixed execution model),
 * record system by this request's prefix.
 */
export async function recordPromptSnapshot(
  runtime: AgentRuntimeInternal,
  input: {
    model: ModelIdentity;
    modelSelectionScope?: "execution";
    entries: readonly RuntimeMessageEntry[];
    traceContext: TraceContext;
  },
): Promise<void> {
  if (!usesPromptSnapshot(runtime) || promptSnapshotFor(runtime, input.model)) return;
  if (input.modelSelectionScope === "execution" || !isSessionModel(runtime, input.model)) return;
  const snapshot: PromptSnapshot = {
    model: { providerId: input.model.providerId, modelId: input.model.modelId },
    system: leadingSystemMessages(input.entries),
  };
  runtime.promptSnapshot = snapshot;
  await savePromptSnapshotEntry(runtime, snapshot, input.traceContext);
}

/** Clear the snapshot after a successful compaction; returns whether there was one (if so, the caller must rebuild the prefix).*/
export async function clearPromptSnapshot(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
): Promise<boolean> {
  if (!usesPromptSnapshot(runtime)) return false;
  const hadSnapshot = Boolean(runtime.promptSnapshot);
  runtime.promptSnapshot = null;
  // Fix reason: it used to skip writing the clear marker when memory had no snapshot. When cold recovery failed to read the snapshot, memory was empty but the store still held the
  // pre-compaction row; exiting without recording after compaction would make the next cold recovery use the pre-compaction system on the post-compaction window.
  // Whether the store row is cleared must not be decided by the in-memory copy; a main session writes it on every successful compaction.
  await savePromptSnapshotEntry(runtime, { cleared: true }, traceContext);
  return hadSnapshot;
}

/** The entry copied to the child session on fork; not copied when there is no snapshot.*/
export function buildForkedPromptSnapshotEntry(
  runtime: AgentRuntimeInternal,
  childSessionId: AgentRuntimeInternal["sessionId"],
) {
  const snapshot = runtime.promptSnapshot;
  if (!snapshot || !usesPromptSnapshot(runtime)) return undefined;
  return promptSnapshotEntry(childSessionId, structuredClone(snapshot));
}

/**
 * legacy fork copies the parent session's current snapshot after creating the child; nothing is written when there is no snapshot.
 * A write failure only logs a warning and never interrupts the fork, same as the main session's snapshot write: a child missing a snapshot is harmless - its first request records
 * one itself; interrupting would leave a child with no messages.
 */
export async function copyPromptSnapshotToFork(
  runtime: AgentRuntimeInternal,
  childSessionId: AgentRuntimeInternal["sessionId"],
  traceContext: TraceContext,
): Promise<void> {
  const entry = buildForkedPromptSnapshotEntry(runtime, childSessionId);
  if (entry) await saveEntry(runtime, entry, traceContext);
}

function isSessionModel(runtime: AgentRuntimeInternal, model: ModelIdentity): boolean {
  const selection = runtime.getSessionModelSelection();
  return selection?.providerId === model.providerId && selection.modelId === model.modelId;
}

function leadingSystemMessages(entries: readonly RuntimeMessageEntry[]): ModelInputMessage[] {
  return entries.slice(0, countContextPrefixMessages(entries)).flatMap((entry) =>
    entry.kind !== "attachment" && entry.message.role === "system"
      ? [
          {
            role: "system" as const,
            content: structuredClone(entry.message.content),
            ...(entry.message.cacheControl
              ? { cacheControl: { ...entry.message.cacheControl } }
              : {}),
          },
        ]
      : [],
  );
}

async function savePromptSnapshotEntry(
  runtime: AgentRuntimeInternal,
  data: PromptSnapshot | { cleared: true },
  traceContext: TraceContext,
): Promise<void> {
  await saveEntry(runtime, promptSnapshotEntry(runtime.sessionId, data), traceContext);
}

/** A snapshot-row write failure only logs a warning; the caller is not interrupted.*/
async function saveEntry(
  runtime: AgentRuntimeInternal,
  entry: ReturnType<typeof promptSnapshotEntry>,
  traceContext: TraceContext,
): Promise<void> {
  try {
    await runtime.sessionStore?.saveSessionEntry?.(entry);
  } catch (error) {
    runtime.logger?.warn("Prompt snapshot write failed", {
      ...traceContextToLogContext(traceContext),
      error: error instanceof Error ? error.message : String(error),
      event: "prompt_snapshot.write_failed",
    });
  }
}

function promptSnapshotEntry(
  sessionId: AgentRuntimeInternal["sessionId"],
  data: PromptSnapshot | { cleared: true },
) {
  const timestamp = Date.now();
  return {
    id: `${sessionId}:runtime-prompt-snapshot`,
    sessionID: sessionId,
    type: SESSION_ENTRY_PROMPT_SNAPSHOT,
    touchSession: false,
    time: { created: timestamp, updated: timestamp },
    data,
  };
}

export function parsePromptSnapshot(data: unknown): PromptSnapshot | null | undefined {
  if (!isRecord(data)) return undefined;
  if (data.cleared === true) return null;
  const { model, system } = data;
  if (
    !isRecord(model) ||
    typeof model.providerId !== "string" ||
    typeof model.modelId !== "string" ||
    !Array.isArray(system)
  )
    return undefined;
  const systemValid = system.every(
    (message) =>
      isRecord(message) &&
      message.role === "system" &&
      (typeof message.content === "string" || Array.isArray(message.content)) &&
      (message.cacheControl === undefined || isRecord(message.cacheControl)),
  );
  if (!systemValid) return undefined;
  return {
    model: { providerId: model.providerId, modelId: model.modelId },
    system: system as ModelInputMessage[],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
