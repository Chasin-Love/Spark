import { describe, expect, it } from "vitest";
import {
  createWorkbenchGroupFromSessions,
  buildWorkbenchSessionKey,
  swapWorkbenchGroupPanes,
} from "@/v4/workbenchGroupStore.js";
import { planSplitGroupEntries } from "@/project-sidebar/splitGroupEntries.js";
import type { ProjectTask } from "@/project-sidebar/contract.js";

const scope = { workspacePath: "/w" };
const a = { workspaceScope: scope, sessionId: "A" };
const b = { workspaceScope: scope, sessionId: "B" };

describe("item 28 split controls", () => {
  it("swaps the chats of two panes and keeps the layout", () => {
    const g = createWorkbenchGroupFromSessions(a, b, "right", { id: "group-1", updatedAt: 1 });
    const paneId = Object.keys(g.panes)[0]!;
    const s = swapWorkbenchGroupPanes(g, "workspace-main", paneId, 2);
    expect(s.primaryBinding.sessionId).toBe("B");
    expect(s.panes[paneId]!.sessionId).toBe("A");
    expect(s.root).toBe(g.root);
    expect(s.focusedPaneId).toBe(g.focusedPaneId);
    expect(swapWorkbenchGroupPanes(g, paneId, paneId)).toBe(g);
    expect(swapWorkbenchGroupPanes(g, "nope", paneId)).toBe(g);
  });

  it("folds the two split chats into one sidebar entry", () => {
    const g = createWorkbenchGroupFromSessions(a, b, "right", { id: "group-1", updatedAt: 1 });
    const mk = (id: string) => ({ taskId: id, title: id, workspacePath: "/w" }) as unknown as ProjectTask;
    const index = {
      [buildWorkbenchSessionKey(scope, "A")]: "group-1",
      [buildWorkbenchSessionKey(scope, "B")]: "group-1",
    };
    const plan = planSplitGroupEntries([mk("A"), mk("C"), mk("B")], index, { "group-1": g });
    expect(plan.leaders.get("A")?.members.map((m) => m.taskId)).toEqual(["A", "B"]);
    expect(plan.folded.has("B")).toBe(true);
    expect(plan.folded.has("C")).toBe(false);
  });
});
