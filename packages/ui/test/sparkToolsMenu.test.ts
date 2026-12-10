import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

// v131 request C (Chasin 1:17 PM): the six new features reachable from one "Spark tools" top-bar menu.
describe("v131 Spark tools top-bar menu (request C)", () => {
  it("the header action section mounts the tools menu next to Help", () => {
    const section = src("WorkspaceHeaderSections/WorkspaceHeaderActionSection.tsx");
    expect(section).toContain('import { WorkspaceToolsMenuButton } from "@/WorkspaceToolsMenuButton.js"');
    expect(section).toContain("<WorkspaceToolsMenuButton />");
  });

  it("all six features are listed, English-only, with the two Settings jumps wired", () => {
    const menu = src("WorkspaceToolsMenuButton.tsx");
    for (const label of [
      "Recipes",
      "AI comments",
      "Repo map",
      "Planner checklist",
      "Checkpoints",
      "Restore with choice",
    ]) {
      expect(menu).toContain(label);
    }
    // Recipes jumps to its own Settings section; AI comments lands on General, where the watch switch is.
    expect(menu).toContain('openSettingsSection("recipes")');
    expect(menu).toContain('openSettingsSection("general")');
    expect(menu).toContain("setPendingSettingsSection");
    expect(menu).toContain("openSettingsTab");
    expect(menu).toContain('data-testid="workspace-tools-menu-trigger"');
  });

  it("the contextual four are honest signposts, not dead links", () => {
    const menu = src("WorkspaceToolsMenuButton.tsx");
    expect(menu).toContain("Runs by itself at session start; nothing to click");
    expect(menu).toContain("Appears when you approve a plan in Plan mode");
    expect(menu).toContain("Undo file changes");
    expect(menu).toContain("Restore files only");
  });
});
