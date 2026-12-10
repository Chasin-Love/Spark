// Idea 2: AI comment watch, host side. One watcher per workspace root; the first session materialized with
// aiCommentWatchEnabled owns it.
//
// v128 security fix: a detected trigger comment is ONLY staged for in-app review. The watch itself never sends
// a model turn and never rewrites the source file. Each staged comment is shown to Chasin with its file, line
// and intended effect; his explicit approve in the app is what sends it (and only then does the marker settle
// to "AI."), and dismiss leaves the file untouched. Warn, never block: every failure logs and the session is
// never affected. The toggle lives in Settings (aiCommentWatchEnabled, default off).

import {
  createAiCommentStage,
  settleTriggerComment,
  startAiCommentWatch,
  type AiCommentStage,
  type StagedAiComment,
} from "@spark/core";
import { uuidv7 } from "@spark/shared";

import type { ForgeProtocolAgentServerContext } from "./server-types.js";

interface WatchEntry {
  close(): void;
  root: string;
  sessionId: string;
  stage: AiCommentStage;
}

const watchesByRoot = new Map<string, WatchEntry>();

/** Staged comments for one workspace root, for the review UI. Empty when the root is not watched. */
export function listStagedAiComments(root: string) {
  return watchesByRoot.get(root)?.stage.list() ?? [];
}

/** Remove a staged comment after the review UI resolved it (approved-and-sent or dismissed). */
export function resolveStagedAiComment(root: string, id: string): boolean {
  const stage = watchesByRoot.get(root)?.stage;
  return stage ? stage.remove(id) : false;
}

export interface AiCommentResolveResult {
  outcome: "sent" | "queued" | "dismissed" | "rejected" | "unknown";
}

/**
 * Protocol handler: list the staged comments for one watched root. Params: { root }.
 */
export function listAiCommentStagedForProtocol(rawParams: unknown): StagedAiComment[] {
  const root = typeof (rawParams as { root?: unknown })?.root === "string" ? (rawParams as { root: string }).root : "";
  return root ? listStagedAiComments(root) : [];
}

/**
 * Protocol handler: apply Chasin's explicit in-app decision on one staged comment. This handler is the ONLY
 * path that sends a staged comment or rewrites its marker, and it runs only on his approve click in the app:
 * "approve" sends the comment text through the same v4 handleCommand path as a typed message (the CommandInbox
 * decides start vs queue exactly as for composer input) and settles the marker to "AI." once admitted;
 * "dismiss" drops the staged entry and leaves the file untouched. Params: { root, id, action }.
 */
export async function resolveAiCommentStagedForProtocol(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<AiCommentResolveResult> {
  const params = rawParams as { root?: unknown; id?: unknown; action?: unknown };
  const root = typeof params?.root === "string" ? params.root : "";
  const id = typeof params?.id === "string" ? params.id : "";
  const action = params?.action === "approve" || params?.action === "dismiss" ? params.action : undefined;
  const entry = root ? watchesByRoot.get(root) : undefined;
  if (!entry || !id || !action) return { outcome: "unknown" };
  const staged = entry.stage.list().find((candidate) => candidate.id === id);
  if (!staged) return { outcome: "unknown" };
  if (action === "dismiss") {
    entry.stage.remove(id);
    context.logger?.info("AI comment dismissed in review", {
      module: "bootstrap.forge_protocol",
      root,
      sessionId: entry.sessionId,
      path: staged.path,
      line: staged.comment.line,
    });
    return { outcome: "dismissed" };
  }
  const gateway = context.v4Gateway;
  if (!gateway) return { outcome: "unknown" };
  try {
    const ack = await gateway.handleCommand({
      commandId: uuidv7(),
      // Host-originated on Chasin's explicit approve, same convention as the legacy session/send path's
      // "legacy-session-send".
      clientId: "ai-comment-watch",
      sessionId: entry.sessionId,
      type: "sendText",
      payload: {
        text: staged.comment.text,
        source: { kind: "aiComment", path: staged.path, line: staged.comment.line },
      },
      issuedAt: Date.now(),
    });
    // Settled and removed only once admitted (started or queued): a rejected/failed command keeps the marker
    // and the staged entry so it can be approved again.
    if (ack.status === "accepted") {
      await settleTriggerComment(staged.path, staged.comment.line);
      entry.stage.remove(id);
      context.logger?.info("AI comment approved in review and sent", {
        module: "bootstrap.forge_protocol",
        root,
        sessionId: entry.sessionId,
        path: staged.path,
        line: staged.comment.line,
      });
      return { outcome: "sent" };
    }
    return { outcome: "rejected" };
  } catch (error) {
    context.logger?.warn("AI comment review: could not send the approved comment", {
      error: error instanceof Error ? error.message : String(error),
      module: "bootstrap.forge_protocol",
      path: staged.path,
      sessionId: entry.sessionId,
    });
    return { outcome: "rejected" };
  }
}

/** Test hook: drop all watchers and stages. */
export function resetAiCommentWatchesForTesting(): void {
  for (const entry of watchesByRoot.values()) entry.close();
  watchesByRoot.clear();
}

export function startAiCommentWatchForSession(input: {
  context: ForgeProtocolAgentServerContext;
  root?: string;
  sessionId: string;
}): void {
  const { context, sessionId } = input;
  const root = input.root?.trim();
  if (!root) return;
  // First session in a workspace wins; a second watcher would double every trigger.
  if (watchesByRoot.has(root)) return;
  if (!context.v4Gateway) return;
  const stage = createAiCommentStage();
  const entry: WatchEntry = {
    root,
    sessionId,
    stage,
    close: () => undefined,
  };
  const handle = startAiCommentWatch({
    root,
    onTrigger: (absolutePath, comment) => {
      // Stage only. Nothing is sent from here and the file is never rewritten from here.
      const staged = stage.add(absolutePath, comment);
      if (!staged) return;
      context.logger?.info("AI comment staged for review", {
        module: "bootstrap.forge_protocol",
        root,
        sessionId,
        path: absolutePath,
        line: comment.line,
        kind: comment.kind,
      });
    },
    onUnavailable: (reason) => {
      context.logger?.warn("AI comment watch unavailable; the feature is off for this session", {
        module: "bootstrap.forge_protocol",
        reason,
        root,
        sessionId,
      });
    },
  });
  entry.close = () => handle.close();
  watchesByRoot.set(root, entry);
  context.logger?.info("AI comment watch started", {
    module: "bootstrap.forge_protocol",
    root,
    sessionId,
  });
}

export function stopAiCommentWatchForSession(sessionId: string): void {
  for (const [root, entry] of watchesByRoot) {
    if (entry.sessionId !== sessionId) continue;
    entry.close();
    watchesByRoot.delete(root);
  }
}
