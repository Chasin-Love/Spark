import { describe, expect, it } from "vitest";
import { buildStrip, stripShortcutIndex, labelOf } from "../src/lib/sparkProjectStrip";
import { selectClearable } from "../src/lib/sparkTaskArchiveRegistry";
describe("project strip", () => {
  it("groups by project, newest first, skips archived", () => {
    const e = buildStrip([
      { taskId: "a", workspacePath: "C:\\x\\one", updatedAt: 5 },
      { taskId: "b", workspacePath: "C:\\x\\one", updatedAt: 9 },
      { taskId: "c", workspacePath: "C:\\x\\two", updatedAt: 7 },
      { taskId: "d", workspacePath: "C:\\x\\three", updatedAt: 99, archived: true },
    ]);
    expect(e.map((x) => x.label)).toEqual(["one", "two"]);
    expect(e[0].newest.taskId).toBe("b");
  });
  it("Alt+digit only", () => {
    const k = { altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, key: "3" };
    expect(stripShortcutIndex(k)).toBe(2);
    expect(stripShortcutIndex({ ...k, ctrlKey: true })).toBeNull();
    expect(stripShortcutIndex({ ...k, key: "9" })).toBeNull();
  });
  it("labelOf", () => expect(labelOf("/a/b/")).toBe("b"));
  it("clear keeps favourites, pinned, archived", () => {
    const r = selectClearable(
      [{ taskId: "1" }, { taskId: "2", pinned: true }, { taskId: "3" }, { taskId: "4", archived: true }],
      ["3"],
    );
    expect(r.map((t) => t.taskId)).toEqual(["1"]);
  });
});
