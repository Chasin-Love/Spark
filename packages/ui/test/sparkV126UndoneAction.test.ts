import { describe, expect, it } from "vitest";
import { commandResultSchema } from "@spark/shared/forge-protocol-v4";
import { useUndoneActionStore } from "@/store/undoneActionStore.js";
import { rewoundUserPromptFromMessages } from "../../../apps/spark-cli/packages/core/src/runtime/helpers/file-rewind-chat-anchor.js";

describe("v126: rewound prompt capture", () => {
  const messages = [
    {
      info: { id: "m1", role: "user" },
      parts: [{ type: "text", text: "first question" }],
    },
    {
      info: { id: "m2", role: "assistant" },
      parts: [{ type: "text", text: "an answer" }],
    },
    {
      info: { id: "m3", role: "user" },
      parts: [
        { type: "text", text: "undo me" },
        { type: "tool", text: undefined },
        { type: "text", text: "with details" },
      ],
    },
  ];

  it("extracts the anchor user message text parts in order", () => {
    expect(rewoundUserPromptFromMessages(messages, "m3")).toBe("undo me\nwith details");
  });

  it("returns nothing for assistant anchors, unknown ids and empty text", () => {
    expect(rewoundUserPromptFromMessages(messages, "m2")).toBeUndefined();
    expect(rewoundUserPromptFromMessages(messages, "missing")).toBeUndefined();
    expect(
      rewoundUserPromptFromMessages(
        [{ info: { id: "m4", role: "user" }, parts: [{ type: "tool" }] }],
        "m4",
      ),
    ).toBeUndefined();
  });
});

describe("v126: applyFileRewind result carries the rewound prompt", () => {
  it("accepts a result with and without rewoundPrompt", () => {
    const base = {
      type: "applyFileRewind",
      applied: true,
      preview: { canApply: true, ignoredFiles: [], safeFiles: [], unsafeFiles: [] },
      response: "ok",
    };
    expect(commandResultSchema.safeParse(base).success).toBe(true);
    const withPrompt = commandResultSchema.safeParse({ ...base, rewoundPrompt: "undo me" });
    expect(withPrompt.success).toBe(true);
    if (withPrompt.success && withPrompt.data.type === "applyFileRewind") {
      expect(withPrompt.data.rewoundPrompt).toBe("undo me");
    }
  });
});

describe("v126: undone action card store", () => {
  it("publishes and clears the undone prompt", () => {
    useUndoneActionStore.getState().setUndonePrompt("undo me");
    expect(useUndoneActionStore.getState().undonePrompt).toBe("undo me");
    useUndoneActionStore.getState().clearUndonePrompt();
    expect(useUndoneActionStore.getState().undonePrompt).toBeNull();
  });
});
