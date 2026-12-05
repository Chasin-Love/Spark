/**
 * Session file-change tracker
 *
 * Records before/after content produced by agent runtime file writes.
 * When the same file is modified multiple times in one turn, only the first before and the last after are kept (head-tail merge).
 *
 * Uses:
 * - Rewind: when rolling back to a turn, restore beforeContent in reverse order
 * - Aggregation: get the final result of all file operations in the whole session
 */

// ---- Spark: what the tracker keeps ----
// Full file bodies are kept in memory and in the saved session (they feed Rewind). Two limits, his yes to item 47d, Nov 27 10:27 PM chat:
// secret files (.env, .env.local, ...) are not stored, and a single file above the size cap is not stored.
// Skipped files only lose Rewind and the diff for that file; nothing the user does is blocked.
export const DEFAULT_CHANGE_TRACKER_MAX_BYTES = 2 * 1024 * 1024;

export function isSecretEnvPath(path: string): boolean {
  const leaf = path.replace(/\\/g, "/").split("/").pop() ?? "";
  return /^\.env(\..*)?$/i.test(leaf);
}

export function shouldTrackFileContent(
  path: string,
  beforeContent: string | null,
  afterContent: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (isSecretEnvPath(path)) return false;
  const parsed = Number(env["SPARK_CHANGE_TRACKER_MAX_BYTES"]);
  const cap = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_CHANGE_TRACKER_MAX_BYTES;
  const size = Math.max(Buffer.byteLength(afterContent), beforeContent ? Buffer.byteLength(beforeContent) : 0);
  return size <= cap;
}

// ---- Type definitions ----

/** Change snapshot of a single file in one turn (head-tail merged) */
interface FileSnapshot {
  path: string;
  /** File content before the first modification of that turn; null means a new file */
  beforeContent: string | null;
  /** Content of the last write of that turn */
  afterContent: string;
  /** Number of writes within that turn */
  writeCount: number;
}

/** File changes of one conversation turn */
interface TurnFileChanges {
  turnIndex: number;
  /** File snapshots involved in that turn, key = path */
  snapshots: Map<string, FileSnapshot>;
  /** Whether that turn's file changes are currently applied in the workspace */
  fileState: "applied" | "reverted";
}

/** Serializable file snapshot (for persistence) */
interface SerializedFileSnapshot {
  path: string;
  beforeContent: string | null;
  afterContent: string;
  writeCount: number;
}

/** Serializable per-turn file changes (for persistence) */
interface SerializedTurnFileChanges {
  turnIndex: number;
  snapshots: SerializedFileSnapshot[];
  fileState?: "applied" | "reverted";
}

// ---- Tracker ----

export class SessionFileChangeTracker {
  private turns: TurnFileChanges[] = [];
  private currentTurnIndex = -1;

  /** Start a new conversation turn, advancing turnIndex */
  newTurn(): number {
    this.currentTurnIndex++;
    this.turns.push({
      turnIndex: this.currentTurnIndex,
      snapshots: new Map(),
      fileState: "applied",
    });
    return this.currentTurnIndex;
  }

  /**
   * Record one file write operation.
   * Read the original file content before writeTextFile executes, and call this method after the write.
   *
   * @param path File path
   * @param beforeContent File content before the write; null means a new file
   * @param afterContent File content after the write
   */
  record(path: string, beforeContent: string | null, afterContent: string): void {
    if (!shouldTrackFileContent(path, beforeContent, afterContent)) return;
    if (this.currentTurnIndex < 0) {
      // If there is no newTurn yet, automatically create the first turn
      this.newTurn();
    }

    const currentTurn = this.turns[this.turns.length - 1]!;
    const existing = currentTurn.snapshots.get(path);

    if (existing) {
      // Same file, same turn: keep the first before, update after
      existing.afterContent = afterContent;
      existing.writeCount++;
    } else {
      currentTurn.snapshots.set(path, {
        path,
        beforeContent,
        afterContent,
        writeCount: 1,
      });
    }
  }

  /** Get the file changes of the specified turn */
  getChangesForTurn(turnIndex: number): FileSnapshot[] {
    const turn = this.turns.find((t) => t.turnIndex === turnIndex);
    if (!turn) return [];
    return Array.from(turn.snapshots.values());
  }

  /** Get the file state of the specified turn */
  getFileStateForTurn(turnIndex: number): "applied" | "reverted" {
    return this.turns.find((turn) => turn.turnIndex === turnIndex)?.fileState ?? "applied";
  }

  /** Update the file state of the specified turn */
  setFileStateForTurn(turnIndex: number, fileState: "applied" | "reverted"): void {
    const turn = this.turns.find((item) => item.turnIndex === turnIndex);
    if (!turn) {
      return;
    }
    turn.fileState = fileState;
  }

  /** Get all file changes after the specified turn (exclusive), in turn order */
  getChangesAfterTurn(turnIndex: number): FileSnapshot[] {
    const result: FileSnapshot[] = [];
    for (const turn of this.turns) {
      if (turn.turnIndex > turnIndex) {
        result.push(...turn.snapshots.values());
      }
    }
    return result;
  }

  /**
   * Compute the file restore operations needed to roll back to the specified turn.
   * Return the content each file should be restored to (null means the file should be deleted).
   * Logic: collect each file's earliest beforeContent across all turns after toTurnIndex.
   * If the file was also modified at or before toTurnIndex, use that turn's afterContent.
   */
  getRewindOperations(toTurnIndex: number): Map<string, string | null> {
    const rewindOps = new Map<string, string | null>();

    // Walk from the newest turn back to toTurnIndex (exclusive), continuously overwriting per file;
    // what remains is the file's earliest beforeContent within the rollback range
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const turn = this.turns[i]!;
      if (turn.turnIndex <= toTurnIndex) break;

      for (const snapshot of turn.snapshots.values()) {
        rewindOps.set(snapshot.path, snapshot.beforeContent);
      }
    }

    // If the file was also modified at or before toTurnIndex, that turn's afterContent should be used
    for (const turn of this.turns) {
      if (turn.turnIndex > toTurnIndex) break;
      for (const snapshot of turn.snapshots.values()) {
        if (rewindOps.has(snapshot.path)) {
          rewindOps.set(snapshot.path, snapshot.afterContent);
        }
      }
    }

    return rewindOps;
  }

  /** Get all files modified in the whole session and their final contents */
  getAllChangedFiles(): Map<string, { originalContent: string | null; finalContent: string }> {
    const result = new Map<string, { originalContent: string | null; finalContent: string }>();

    for (const turn of this.turns) {
      for (const snapshot of turn.snapshots.values()) {
        const existing = result.get(snapshot.path);
        if (existing) {
          // Update finalContent, keep originalContent
          existing.finalContent = snapshot.afterContent;
        } else {
          result.set(snapshot.path, {
            originalContent: snapshot.beforeContent,
            finalContent: snapshot.afterContent,
          });
        }
      }
    }

    return result;
  }

  /** Get the current turn index */
  getCurrentTurnIndex(): number {
    return this.currentTurnIndex;
  }

  /** Backfill the current turn cursor for legacy tasks that only have message history and no fileChanges */
  restoreCurrentTurnIndex(turnIndex: number): void {
    if (!Number.isFinite(turnIndex)) {
      return;
    }

    // Bugfix: history tasks like external imports often only have messages.turnIndex and no fileChanges.
    // If the cursor is not backfilled to the last turn on restore, the next sendPrompt restarts numbering from 0,
    // letting continuation messages and imported history land in the same turn, further skewing the fork/retry boundary judgment.
    this.currentTurnIndex = Math.max(this.currentTurnIndex, Math.trunc(turnIndex));
  }

  /** Get the total number of turns */
  getTurnCount(): number {
    return this.turns.length;
  }

  // ---- Serialization/deserialization (for persistence) ----

  /** Serialize to a JSON-able structure */
  serialize(): SerializedTurnFileChanges[] {
    return this.turns.map((turn) => ({
      turnIndex: turn.turnIndex,
      snapshots: Array.from(turn.snapshots.values()),
      fileState: turn.fileState,
    }));
  }

  /** Restore from serialized data */
  static deserialize(data: SerializedTurnFileChanges[]): SessionFileChangeTracker {
    const tracker = new SessionFileChangeTracker();
    for (const turn of data) {
      const snapshots = new Map<string, FileSnapshot>();
      for (const s of turn.snapshots) {
        snapshots.set(s.path, { ...s });
      }
      tracker.turns.push({
        turnIndex: turn.turnIndex,
        snapshots,
        fileState: turn.fileState ?? "applied",
      });
    }
    tracker.currentTurnIndex = data.length > 0 ? data[data.length - 1]!.turnIndex : -1;
    return tracker;
  }

  /** Truncate to the specified turn (inclusive), deleting all records after it */
  truncateAfterTurn(turnIndex: number): void {
    this.turns = this.turns.filter((t) => t.turnIndex <= turnIndex);
    this.currentTurnIndex = this.turns.length > 0 ? this.turns[this.turns.length - 1]!.turnIndex : -1;
  }
}
