// The contentProfile="index" trimming of session/read.
// Background: every time a turn completes / the title changes / it becomes visible, the task index does an existing-only read of the session,
// and the old implementation got the full history (a single line of a long session can reach ~15MB), saturating host stdio and JSON parsing,
// while the index needs only title / searchableText / hasUserVisibleContent / status / model.
// Here only the large payload fields that none of these derivations read are stripped, keeping the number, order, id, type and metadata of messages / parts unchanged,
// so that the visibility and projection policy decisions are exactly the same as the full snapshot (spec: docs/task/task-sqlite-index.md "Index read profile").
// messageLimit cannot be used instead: searchableText takes the first 200K characters and the title falls back to the first real user input, both depending on the start of the history.
import type { SparkSessionStateSnapshot } from "./zcode-protocol/index.js";
import type { SparkMessagePart, SparkMessageWithParts } from "./zcode-protocol-legacy-types.js";

export type SparkSessionContentProfile = "full" | "index";

const ELIDED_DATA_URL = "data:,";

function elidePartForIndex(part: SparkMessagePart): SparkMessagePart {
  switch (part.type) {
    case "reasoning":
      return part.text ? { ...part, text: "" } : part;
    case "file":
      return part.url.startsWith("data:") && part.url !== ELIDED_DATA_URL
        ? { ...part, url: ELIDED_DATA_URL }
        : part;
    case "tool": {
      const state = part.state;
      switch (state.status) {
        case "pending":
          return { ...part, state: { ...state, input: {}, raw: "" } };
        case "running":
          return {
            ...part,
            state: { ...state, input: {}, ...(state.metadata ? { metadata: {} } : {}) },
          };
        case "completed":
          return { ...part, state: { ...state, input: {}, output: "", metadata: {} } };
        case "error":
          return {
            ...part,
            state: { ...state, input: {}, error: "", ...(state.metadata ? { metadata: {} } : {}) },
          };
        default:
          return part;
      }
    }
    default:
      return part;
  }
}

function elideMessageForIndex(message: SparkMessageWithParts): SparkMessageWithParts {
  let changed = false;
  const parts = message.parts.map((part) => {
    const next = elidePartForIndex(part);
    if (next !== part) changed = true;
    return next;
  });
  return changed ? { ...message, parts } : message;
}

/** Generate a lightweight snapshot dedicated to the task index; it does not modify its input (the CLI-side messages may come from a shared cache). */
export function elideSessionSnapshotForIndex<T extends SparkSessionStateSnapshot>(snapshot: T): T {
  return { ...snapshot, messages: snapshot.messages.map(elideMessageForIndex) };
}
