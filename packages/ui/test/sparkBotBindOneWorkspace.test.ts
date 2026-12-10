import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// #23 (his pick, 12-01): new bots bind to ONE workspace by default; "All workspaces" and several bots in one workspace stay a deliberate choice.
describe("bot bind scope default", () => {
  const dialog = readFileSync(resolve(__dirname, "../src/BotsDialog.tsx"), "utf8");
  const service = readFileSync(resolve(__dirname, "../../services/src/bots/botsService.ts"), "utf8");
  it("a new bot draft takes a default workspace when one exists", () => {
    expect(dialog).toContain("defaultWorkspaceId?: string");
    expect(dialog).toContain("params.defaultWorkspaceId ? [params.defaultWorkspaceId] : [ALL_BOT_WORKSPACES]");
    expect(dialog).toContain("defaultWorkspaceId: workspaceRefs[0]?.id");
  });
  it("the bind code scope falls back to the bot's own workspace list, not all", () => {
    expect(service).toContain("params.allowedWorkspaces ?? (bot.allowedWorkspaces.length > 0 ? bot.allowedWorkspaces : [ALL_BOT_WORKSPACES])");
  });
  it("the all-workspaces choice and the wrong-code warning still exist (warn, never block)", () => {
    expect(readFileSync(resolve(__dirname, "../src/BotsDialog/WorkspaceAccessCard.tsx"), "utf8")).toContain("ALL_BOT_WORKSPACES");
    expect(service).toContain("covers ALL workspaces");
    expect(service).toContain("badBindAttempts += 1");
  });
});
