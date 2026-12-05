// ============================================================
// The workspace-transcript read face (the implementation body of the two workspace methods of DynamicWorkflowRunPort)
// ============================================================
//
// A run `files.*` / `git.*` / `world.run` calls are `dwf_node` rows with `kind in {world-read,
// world-run}` in the journal: `input_json` (migration 0030) is the op and args, `result_json` the body.
// The UI replays them into tool cards - the listing (without bodies) comes first; bodies are fetched when expanded.
//
// Split out of dynamic-workflow-run-service.ts (that file was already in max-lines debt), for the same
// reason as artifact-read.ts for artifacts.
//
// **The authorization chain** (the same discipline as readArtifact; both queries walk it):
//
//   the caller-given runId
//        |-(1) does the dwf_run row exist?                          no => undefined
//        |-(2) is the row parent_session_id == this-service parent? no => undefined
//        `-(3) only then touch the node rows
//
// The listing is authorized too, not only the bodies: a `files.read` body is workspace file content, and the args on the listing are already paths and
// command lines - neither should be let through for "not your run". The three refusals normalize into undefined (the gateway normalizes to an empty listing /
// not found), never telling an out-of-bounds caller which half it guessed right.

import type { DwfRunIntrospectionQueries, DwfWorldNodeRow } from "@spark/adapters/storage";
import type {
  DynamicWorkflowRunError,
  DynamicWorkflowRunWorkspaceNode,
  DynamicWorkflowRunWorkspaceNodeResult,
  DynamicWorkflowRunWorkspaceNodeResultQuery,
  DynamicWorkflowRunWorkspaceNodeSummary,
} from "@spark/contracts";
import type { JournalStorePort, NodeRecord } from "@spark/dynamic-workflow";

/** The display length of failure info (= the protocol-side `WORKFLOW_WORKSPACE_LIMITS.maxErrorMessageLength`). */
const ERROR_MESSAGE_MAX_CHARS = 2000;

/**
 * A journal with the workspace read faces. The sole source of the signature is {@link DwfRunIntrospectionQueries} in adapters
 * (`import type`, zero runtime dependency) - the same argument as the artifact read face: `listWorldNodes` is not on the engine
 * {@link JournalStorePort} (the engine never enumerates nodes by kind), so it can only be wired in by capability probing.
 */
interface WorkspaceReadableJournal
  extends JournalStorePort, Pick<DwfRunIntrospectionQueries, "listWorldNodes"> {}

/** Whether the journal carries the workspace read faces. Deliberately a sibling of `supportsArtifactReads` instead of widening it (the same argument). */
export function supportsWorkspaceReads(
  journal: JournalStorePort,
): journal is WorkspaceReadableJournal {
  return typeof (journal as Partial<DwfRunIntrospectionQueries>).listWorldNodes === "function";
}

interface WorkflowWorkspaceReadDeps {
  journal: JournalStorePort;
  /** This-service parent session (= this app session). The comparison target of step (2) of the authorization chain. */
  parentSessionId: string;
}

/** The authorization chain steps (1) and (2). `getRun` is on the engine port and needs no introspection probing. */
function authorizeRun(deps: WorkflowWorkspaceReadDeps, runId: string): boolean {
  const run = deps.journal.getRun(runId);
  if (run === undefined) return false;
  // Old rows with parent_session_id NULL are **not let through**: "cannot be judged" is not "judged pass".
  return run.parentSessionId !== undefined && run.parentSessionId === deps.parentSessionId;
}

/** The workspace-transcript listing: world rows in persistence order, without bodies. */
export async function listWorkspaceNodesFrom(
  deps: WorkflowWorkspaceReadDeps,
  runId: string,
): Promise<readonly DynamicWorkflowRunWorkspaceNode[] | undefined> {
  if (!supportsWorkspaceReads(deps.journal)) return undefined;
  if (!authorizeRun(deps, runId)) return undefined;
  return deps.journal.listWorldNodes(runId).map(toWorkspaceNode);
}

function toWorkspaceNode(row: DwfWorldNodeRow): DynamicWorkflowRunWorkspaceNode {
  const summary = summaryOf(row);
  return {
    siteId: row.siteId,
    ordinal: row.ordinal,
    kind: row.kind === "world-run" ? "world-run" : "world-read",
    ...(row.input === undefined
      ? {}
      : {
          op: row.input.op,
          args: row.input.args,
          ...(row.input.truncated === true ? { inputTruncated: true as const } : {}),
        }),
    status: row.status,
    ...(row.error === undefined ? {} : { error: toRunError(row.error) }),
    ...(summary === undefined ? {} : { summary }),
    createdAt: row.timeCreated,
    updatedAt: row.timeUpdated,
  };
}

/** The storage-layer in-database summary -> the port shape; only rows settled successfully (with a body) have one. */
function summaryOf(row: DwfWorldNodeRow): DynamicWorkflowRunWorkspaceNodeSummary | undefined {
  if (row.status !== "completed" || row.resultBytes === undefined) return undefined;
  return {
    resultBytes: row.resultBytes,
    ...(row.resultCount === undefined ? {} : { resultCount: row.resultCount }),
    ...(row.exitCode === undefined ? {} : { exitCode: row.exitCode }),
    ...(row.stdoutBytes === undefined ? {} : { stdoutBytes: row.stdoutBytes }),
    ...(row.stderrBytes === undefined ? {} : { stderrBytes: row.stderrBytes }),
  };
}

/** The journal `WorkflowErrorJson` -> the port code + message (the other fields do not leave the port; the message is tail-cut). */
function toRunError(error: { code: string; message: string }): DynamicWorkflowRunError {
  const message =
    error.message.length > ERROR_MESSAGE_MAX_CHARS
      ? `${error.message.slice(0, ERROR_MESSAGE_MAX_CHARS - 1)}…`
      : error.message;
  return { code: error.code, message };
}

/** One node body, shape-preservedly bounded by `query.maxBytes`. */
export async function readWorkspaceNodeResultFrom(
  deps: WorkflowWorkspaceReadDeps,
  runId: string,
  siteId: string,
  ordinal: number,
  query: DynamicWorkflowRunWorkspaceNodeResultQuery,
): Promise<DynamicWorkflowRunWorkspaceNodeResult | undefined> {
  if (!authorizeRun(deps, runId)) return undefined;
  const node = deps.journal.getNode(runId, siteId, ordinal);
  if (node === undefined) return undefined;
  if (node.kind !== "world-read" && node.kind !== "world-run") return undefined;
  return toNodeResult(node, query.maxBytes);
}

function toNodeResult(node: NodeRecord, maxBytes: number): DynamicWorkflowRunWorkspaceNodeResult {
  if (node.status === "failed") {
    return {
      status: "failed",
      ...(node.error === undefined ? {} : { error: toRunError(node.error) }),
      truncated: false,
      totalBytes: 0,
    };
  }
  if (node.status !== "completed" || !("result" in node)) {
    return { status: node.status, truncated: false, totalBytes: 0 };
  }
  const bounded = boundWorkspaceResult(node.result, maxBytes);
  return {
    status: "completed",
    result: bounded.result,
    truncated: bounded.truncated,
    totalBytes: bounded.totalBytes,
  };
}

// ---- shape-preserving bounding ----
// The engine-side `WORLD_READ_CAPS` policy is "refuse on overflow, never truncate and add a flag bit" - that is the script data face,
// A half grep result would have the script make wrong decisions. This is the audit face: what a card wants is "what ran, what the first few hundred lines are",
// and a truncation **stated** as truncation (`truncated` + `totalBytes`) is far more useful than a "too big to read".

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Cut a string to <= maxBytes UTF-8 bytes, never cutting inside a surrogate pair. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const bytes = Buffer.from(text, "utf8").subarray(0, Math.max(0, maxBytes));
  // Drop an incomplete trailing multi-byte sequence: decode would replace it with U+FFFD, and we would rather lose one character.
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1]! & 0b1100_0000) === 0b1000_0000) end -= 1;
  if (end > 0 && (bytes[end - 1]! & 0b1100_0000) === 0b1100_0000) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

/**
 * Bound by body shape:
 * - strings (read / diff / status): tail-cut;
 * - arrays (glob / grep / changedFiles / log): accumulate item by item, tail-cut what does not fit;
 * - `world.run` `{exitCode, stdout, stderr}`: exitCode always kept, the two output channels each get half the budget;
 * - others: as-is when serialized under the cap; over it, degrade into a tail-cut JSON text (the shape can no longer be preserved).
 */
export function boundWorkspaceResult(
  result: unknown,
  maxBytes: number,
): { result: unknown; truncated: boolean; totalBytes: number } {
  const serialized = JSON.stringify(result) ?? "null";
  const totalBytes = utf8ByteLength(serialized);
  if (totalBytes <= maxBytes) return { result, truncated: false, totalBytes };

  if (typeof result === "string") {
    return { result: truncateUtf8(result, maxBytes), truncated: true, totalBytes };
  }
  if (Array.isArray(result)) {
    const kept: unknown[] = [];
    let used = 2; // square brackets
    for (const item of result) {
      const itemBytes = utf8ByteLength(JSON.stringify(item) ?? "null") + 1;
      if (used + itemBytes > maxBytes) break;
      kept.push(item);
      used += itemBytes;
    }
    return { result: kept, truncated: true, totalBytes };
  }
  if (isRunResult(result)) {
    const overhead = utf8ByteLength(JSON.stringify({ ...result, stdout: "", stderr: "" }));
    const budget = Math.max(0, maxBytes - overhead);
    const stderrWant = utf8ByteLength(result.stderr);
    const stdoutWant = utf8ByteLength(result.stdout);
    // Half each; an unused balance on one channel goes to the other.
    const stderrBudget = Math.min(stderrWant, Math.max(budget >> 1, budget - stdoutWant));
    const stdoutBudget = Math.max(0, budget - stderrBudget);
    return {
      result: {
        ...result,
        stdout: truncateUtf8(result.stdout, stdoutBudget),
        stderr: truncateUtf8(result.stderr, stderrBudget),
      },
      truncated: true,
      totalBytes,
    };
  }
  return { result: truncateUtf8(serialized, maxBytes), truncated: true, totalBytes };
}

function isRunResult(
  value: unknown,
): value is { exitCode: number; stdout: string; stderr: string } & Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = value as Record<string, unknown>;
  return (
    typeof fields.exitCode === "number" &&
    typeof fields.stdout === "string" &&
    typeof fields.stderr === "string"
  );
}
