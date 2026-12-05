/**
 * The driver **observation** vocabulary of one ask: usage ({@link AskStats}) and progress ({@link AskProgress}) -
 * the two halves reported at one turn resolution, one half the ledger, the other "is it still moving".
 *
 * Split out of types.ts for the same reason as imported-cache-types.ts: that contract reached the oxlint max-lines
 * limit. The public surface is unchanged - types.ts re-exports every name here in place, import paths still `./types.js`.
 */

/** The usage statistics the driver reports on each completed ask. */
export interface AskStats {
  tokens: number;
  toolCalls: number;
  turns: number;
  /**
   * Among them, the count of calls that **saw or touched the outside world**: reading files, running commands, accessing the network.
   * Protocol tools that only hand a result or question back to the engine (`submit_result`, `escalate`) are excluded, so a typed ask that only answers
   * is 0 here - such an ask is **pure**, depending only on the instructions and the transcript prefix, and can still settle from cache after the import cache closes.
   * Old journal rows lack this key and are all treated as "touched" (conservative).
   */
  worldToolCalls?: number;
}

/**
 * The character cap of `instructionsHead` on `node-queued` (240). Enough for one or two sentences accounting for this ask,
 * without growing a copy of the instructions onto the event table - the full instructions live on the `dwf_node.input_json` side.
 */
export const INSTRUCTIONS_HEAD_MAX_CHARS = 240;

/** The character cap of `lastTool.name` on `node-progress` (64): a tool name, not a description. */
export const LAST_TOOL_NAME_MAX_CHARS = 64;

/**
 * The character cap of `lastTool.target` on `node-progress` (120): a human-readable clue (a file path /
 * a command head), not the argument itself - an argument can hold anything, while this event is read by the main agent and drawn by the GUI.
 */
export const LAST_TOOL_TARGET_MAX_CHARS = 120;

/**
 * The most recently observed tool call (the `lastTool` of {@link AskProgress}).
 * `target` is a **clue** for humans, not the argument: file tools give the path, Bash the command head, absent when unrecognizable.
 */
export interface AskLastTool {
  /** The tool name, <= {@link LAST_TOOL_NAME_MAX_CHARS}. */
  name: string;
  /** The short target, <= {@link LAST_TOOL_TARGET_MAX_CHARS}; absent when undecidable (no placeholder synthesized). */
  target?: string;
}

/**
 * The progress of one ask at **the moment a turn resolves**.
 * The two halves of the same driver report as {@link AskStats}: stats are the ledger (tokens), progress is "is it still moving".
 */
export interface AskProgress {
  /** The count of turns resolved within this ask, from 1 (nudge rounds counted; repair rounds not - they do not end a turn). */
  turn: number;
  /** The accumulated tool-call count within this ask, the same counter as {@link AskStats.toolCalls}. */
  toolCalls: number;
  lastTool?: AskLastTool;
}
