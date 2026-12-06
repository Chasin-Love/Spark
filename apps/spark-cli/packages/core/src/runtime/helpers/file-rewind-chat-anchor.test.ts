import { describe, expect, it } from "vitest";
import { conversationRewindAnchorAfterCheckpoint } from "./file-rewind-chat-anchor.js";
import type { CheckpointCreatedPayload } from "../deps.js";

const checkpoint = (checkpointId: string, messageId: string): CheckpointCreatedPayload =>
  ({ checkpointId, messageId }) as CheckpointCreatedPayload;

describe("v124 idea 5: conversation rewind anchor after checkpoint", () => {
  const checkpoints = [checkpoint("c1", "m1"), checkpoint("c2", "m2")];
  const order = ["m1", "m2", "m3", "m4"];

  it("anchors on the message right after the checkpoint's message", () => {
    expect(conversationRewindAnchorAfterCheckpoint(checkpoints, order, "c1")).toBe("m2");
    expect(conversationRewindAnchorAfterCheckpoint(checkpoints, order, "c2")).toBe("m3");
  });

  it("returns undefined when the checkpoint's message is already last (chat untouched)", () => {
    expect(conversationRewindAnchorAfterCheckpoint([checkpoint("c9", "m4")], order, "c9")).toBeUndefined();
  });

  it("returns undefined for an unknown checkpoint or a message outside the active branch", () => {
    expect(conversationRewindAnchorAfterCheckpoint(checkpoints, order, "nope")).toBeUndefined();
    expect(conversationRewindAnchorAfterCheckpoint([checkpoint("c8", "mx")], order, "c8")).toBeUndefined();
  });
});
