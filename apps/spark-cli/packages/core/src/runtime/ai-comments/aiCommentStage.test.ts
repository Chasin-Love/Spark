import { describe, expect, it, vi } from "vitest";

import { createAiCommentStage } from "./aiCommentStage.js";

const comment = { line: 2, kind: "act" as const, text: "rename this", key: "act:rename this" };

describe("createAiCommentStage", () => {
  it("stages, lists and removes entries with stable ids", () => {
    const stage = createAiCommentStage();
    const entry = stage.add("/w/a.ts", comment);
    expect(entry?.id).toBe("/w/a.ts:2:act:rename this");
    expect(stage.list()).toHaveLength(1);
    expect(stage.remove(entry!.id)).toBe(true);
    expect(stage.list()).toHaveLength(0);
    expect(stage.remove(entry!.id)).toBe(false);
  });

  it("dedupes the same comment and notifies subscribers on add and remove", () => {
    const stage = createAiCommentStage();
    const listener = vi.fn();
    stage.subscribe(listener);
    expect(stage.add("/w/a.ts", comment)).toBeDefined();
    expect(stage.add("/w/a.ts", comment)).toBeUndefined();
    expect(stage.list()).toHaveLength(1);
    stage.remove(`${"/w/a.ts"}:2:act:rename this`);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
