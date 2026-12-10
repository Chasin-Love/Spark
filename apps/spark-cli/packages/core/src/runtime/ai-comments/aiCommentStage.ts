// v128: staged review for watched AI comments. A detected trigger comment is ONLY staged here - it is never
// sent to the model and its marker is never rewritten by the watch itself. The renderer shows each staged
// comment (file, line, intended effect) and Chasin approves or dismisses it in the app; approval is what sends,
// and the marker settles to "AI." only after that send is admitted. Spark's own code; aider (Apache-2.0) is the
// idea source only.

import type { AiTriggerComment } from "./aiCommentWatch.js";

export interface StagedAiComment {
  /** Stable id for approve/dismiss: path + line + kind + text. */
  id: string;
  path: string;
  comment: AiTriggerComment;
  stagedAt: number;
}

export interface AiCommentStage {
  /** Stage a detected comment. Returns the entry, or undefined when this exact comment is already staged. */
  add(path: string, comment: AiTriggerComment): StagedAiComment | undefined;
  /** All staged comments, oldest first. */
  list(): StagedAiComment[];
  /** Remove one staged comment (approved-and-sent or dismissed). Returns false when unknown. */
  remove(id: string): boolean;
  /** Notify on every stage change (add or remove). Returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/** In-memory stage. One per watched workspace root; a session restart re-detects anything still marked. */
export function createAiCommentStage(now: () => number = Date.now): AiCommentStage {
  const entries: StagedAiComment[] = [];
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    add(path, comment) {
      const id = `${path}:${comment.line}:${comment.key}`;
      if (entries.some((entry) => entry.id === id)) return undefined;
      const entry: StagedAiComment = { id, path, comment, stagedAt: now() };
      entries.push(entry);
      notify();
      return entry;
    },
    list() {
      return entries.slice();
    },
    remove(id) {
      const index = entries.findIndex((entry) => entry.id === id);
      if (index < 0) return false;
      entries.splice(index, 1);
      notify();
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
