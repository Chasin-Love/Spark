import { describe, expect, it } from "vitest";
import {
  EDITOR_CHECKLIST_MAX_ITEMS,
  findLatestApprovedPlan,
  hashPlanMarkdown,
  loadEditorChecklistState,
  parsePlanChecklistItems,
  saveEditorChecklistState,
  type EditorChecklistStorage,
} from "@/v4/editorChecklist.js";

function memoryStorage(): EditorChecklistStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

describe("v123 idea 3: plan checklist parser", () => {
  it("parses top-level numbered items", () => {
    expect(parsePlanChecklistItems("1. Add the parser\n2. Wire the card\n3. Test it")).toEqual([
      "Add the parser",
      "Wire the card",
      "Test it",
    ]);
  });

  it("parses bullets, keeps sub-points with their parent, and ignores headings", () => {
    const plan = "# Plan\n- First step\n  - a sub-point stays put\n- Second step\n";
    expect(parsePlanChecklistItems(plan)).toEqual(["First step", "Second step"]);
  });

  it("falls back to one item for an unstructured plan", () => {
    expect(parsePlanChecklistItems("Just do the thing")).toEqual(["Just do the thing"]);
    expect(parsePlanChecklistItems("## Do it\nsome detail")).toEqual(["Do it"]);
    expect(parsePlanChecklistItems("")).toEqual([]);
  });

  it("caps the item count", () => {
    const plan = Array.from({ length: 40 }, (_, i) => `${i + 1}. step ${i + 1}`).join("\n");
    expect(parsePlanChecklistItems(plan)).toHaveLength(EDITOR_CHECKLIST_MAX_ITEMS);
  });
});

describe("v123 idea 3: latest approved plan", () => {
  it("takes the plan from a successful ExitPlanMode output", () => {
    const approved = findLatestApprovedPlan([
      { toolName: "ExitPlanMode", status: "success", output: { plan: "1. A\n2. B" } },
    ]);
    expect(approved?.items).toEqual(["A", "B"]);
  });

  it("skips pending and rejected calls, and the latest approval wins", () => {
    const approved = findLatestApprovedPlan([
      { toolName: "ExitPlanMode", status: "success", output: { plan: "1. Old" } },
      { toolName: "ExitPlanMode", status: "pendingApproval", input: { plan: "1. Pending" } },
      { toolName: "ExitPlanMode", status: "success", output: { plan: null } },
      { toolName: "ExitPlanMode", status: "success", output: { plan: "1. New\n2. Newer" } },
    ]);
    expect(approved?.items).toEqual(["New", "Newer"]);
  });

  it("ignores other tools and handles half-finished streaming inputText", () => {
    expect(
      findLatestApprovedPlan([
        { toolName: "Read", status: "success", output: { plan: "1. Not a plan tool" } },
        { toolName: "ExitPlanMode", status: "success", inputText: "{\"plan\":\"unclosed" },
      ]),
    ).toBeUndefined();
  });
});

describe("v123 idea 3: checklist state", () => {
  it("remembers ticks per session and plan, and resets on a new plan", () => {
    const storage = memoryStorage();
    const hashA = hashPlanMarkdown("1. A\n2. B");
    const state = loadEditorChecklistState("s1", hashA, 2, storage);
    saveEditorChecklistState("s1", { ...state, ticks: [true, false] }, storage);
    expect(loadEditorChecklistState("s1", hashA, 2, storage).ticks).toEqual([true, false]);
    // A different session and a different plan both start fresh.
    expect(loadEditorChecklistState("s2", hashA, 2, storage).ticks).toEqual([false, false]);
    expect(loadEditorChecklistState("s1", hashPlanMarkdown("1. C"), 1, storage).ticks).toEqual([
      false,
    ]);
  });

  it("degrades to fresh state on broken storage content (warn, never block)", () => {
    const storage = memoryStorage();
    storage.map.set("spark.editorChecklist.v1.s1", "not json{");
    expect(loadEditorChecklistState("s1", "h", 3, storage).ticks).toEqual([
      false,
      false,
      false,
    ]);
  });
});
