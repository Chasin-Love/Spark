// ============================================================
// The bounded input of world-read / world-run nodes
// ============================================================
// `inputHash` only answers "is it the same input"; the workspace transcript must answer "what the input was". Here
// `{op, args}` is compressed into 4 KB: the vast majority of inputs (a path, a pattern, one argv) are far below the cap and
// persist as-is; only the likes of `world.run("node", ["-e", <a large stretch of code>])` get cut. Truncation is a **per-item
// string preview** rather than a wholesale drop - on the audit surface "ran node -e … (truncated)" is far more useful than a NULL.

import { WORLD_READ_INPUT_MAX_BYTES, type WorldReadInput } from "./types.js";

/** The maximum characters kept per argument in truncation mode: 4 KB split evenly among at most 8 arguments, minus serialization overhead. */
const TRUNCATED_ARG_MAX_CHARS = 400;
const MAX_ARGS_KEPT = 8;

/** UTF-8 byte count. `TextEncoder`, not `Buffer`: this package keeps zero node-builtin dependencies (the same discipline as engine.ts). */
function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The string preview of one argument: strings verbatim, everything else JSON; overlong tails cut with an ellipsis. */
function previewArg(value: unknown): string {
  let text: string;
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > TRUNCATED_ARG_MAX_CHARS
    ? `${text.slice(0, TRUNCATED_ARG_MAX_CHARS)}…`
    : text;
}

/**
 * Compresses `{op, args}` to within {@link WORLD_READ_INPUT_MAX_BYTES}.
 *
 * The fast path: serialized and within the cap, returned as-is (arguments keep their original types - the opts object of `world.run`,
 * the numbers of `git.log` are still themselves). The slow path: each argument swapped for a string preview, at most 8, with `truncated` set.
 * Unserializable arguments (cyclic, BigInt) walk the same slow path - they were unrepresentable in the journal anyway.
 */
export function boundWorldReadInput(op: string, args: readonly unknown[]): WorldReadInput {
  const plain: WorldReadInput = { op, args: [...args] };
  try {
    const text = JSON.stringify(plain);
    if (text !== undefined && utf8Length(text) <= WORLD_READ_INPUT_MAX_BYTES) return plain;
  } catch {
    // Lands on the preview path below.
  }
  return {
    op,
    args: args.slice(0, MAX_ARGS_KEPT).map(previewArg),
    truncated: true,
  };
}
