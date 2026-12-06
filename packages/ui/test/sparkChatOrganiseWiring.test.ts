import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const rd = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
describe("v38 wiring pins (text only, not a render test)", () => {
  const rows = rd("../src/project-sidebar/ProjectTaskRows.tsx");
  const index = rd("../src/project-sidebar/index.tsx");
  const item = rd("../src/TaskListItem.tsx");
  it("project lists use folders, the pinned list does not", () => {
    expect(rows).toContain('const foldersEnabled = kind === "project";');
    expect(rows).toContain("grouped.byFolder[folder.id]");
    expect(rows).toContain("<OrganiseMenuItems");
  });
  it("favourites tiles are shown above pinned in the projects and grouped views", () => {
    expect(index.match(/<SidebarFavourites/g)?.length).toBe(2);
  });
  it("task rows carry the task id so a drag can name its chat", () => {
    expect(item).toContain("data-task-id={task.taskId}");
    expect(rows).toContain('closest?.("[data-task-id]")');
  });
});
describe("v39 open beside", () => {
  const rows = rd("../src/project-sidebar/ProjectTaskRows.tsx");
  const shell = rd("../src/app-shell/WorkspaceShellLayout.tsx");
  const place = rd("../src/v4/workbenchSessionPlacement.ts");
  it("the right-click menu offers Open beside and it reaches the split host", () => {
    // v127: the gate is "not on screen" (not "not active"), so cancelling a split re-offers Open beside.
    expect(rows).toContain("openBeside && !onScreen");
    expect(shell).toContain("openBeside={handleOpenSessionBeside}");
    expect(place).toContain("export function openSessionBeside");
    expect(place).toContain('splitSessionIntoGroup(anchorPaneId, "right"');
  });
  it("the project list has a Chats label whose + asks what to create (item 29)", () => {
    expect(rows).toContain("<ChatsPlusMenu");
    expect(rows).toContain("onNewChat={newChat}");
  });
});
describe("v39 no forced login", () => {
  const root = rd("../src/Root.tsx");
  it("automatic login reasons are dropped, manual ones stay", () => {
    expect(root).toContain('resolved === "startup-provider-required"');
    expect(root).toContain('resolved === "session-expired"');
    expect(root).toContain('resolved === "logout-provider-required"');
    expect(root).toContain("setWelcomeScreenOpenReasonRaw");
  });
});
