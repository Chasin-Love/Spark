import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  closeWorkbenchGroupPane,
  createWorkbenchGroupFromSessions,
} from "@/v4/workbenchGroupStore.js";
import { DEFAULT_FRAME_COLOR, frameColorForProject, readFrameColorStore } from "@/lib/sparkFrameColor.js";
import { TASK_GROUP_COLORS, TASK_GROUP_SOLID_COLOR } from "@/project-sidebar/grouped/types.js";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const scope = { workspacePath: "/w" };
const a = { workspaceScope: scope, sessionId: "A" };
const b = { workspaceScope: scope, sessionId: "B" };

describe("v116b item 38: split chip colours", () => {
  it("chips use the frame pill colours, never the popup colours", () => {
    const s = src("project-sidebar/SplitGroupRow.tsx");
    expect(s).not.toContain("--color-popover");
    expect(s).not.toContain("opacity-75");
    expect(s).toContain("--spark-pill-active");
  });
});

describe("v116b item 40: split has two states", () => {
  it("has no expand control; X really ends a two-chat split", () => {
    expect(src("v4/ConversationHeader.tsx")).not.toContain("v4-pane-expand");
    expect(src("v4/paneSplitControlsContext.tsx")).not.toContain("expandPane:");
    const g = createWorkbenchGroupFromSessions(a, b, "right", { id: "group-1", updatedAt: 1 });
    const paneId = Object.keys(g.panes)[0]!;
    expect(closeWorkbenchGroupPane(g, paneId)).toBeNull();
    expect(closeWorkbenchGroupPane(g, "workspace-main")).toBeNull();
  });
});

describe("v116b item 39: groups are visible", () => {
  it("every group colour has a solid colour", () => {
    for (const c of TASK_GROUP_COLORS) expect(TASK_GROUP_SOLID_COLOR[c]).toMatch(/^#[0-9a-f]{6}$/);
  });
  it("group header is filled, task rows carry a group tag", () => {
    expect(src("project-sidebar/grouped/group-item.tsx")).toContain("TASK_GROUP_SOLID_COLOR[node.group.color]");
    expect(src("project-sidebar/ProjectTaskRows.tsx")).toContain("task-row-group-tag");
  });
});

describe("v116b item 37: old separation flag ignored", () => {
  it("project colours show even if the old flag was saved", () => {
    const store = readFrameColorStore({ getItem: () => JSON.stringify({ byProject: { p: "#9fb8a3" }, separationOff: true }) });
    expect(frameColorForProject(store, "p")).toBe("#9fb8a3");
    expect(frameColorForProject(store, "other")).toBe(DEFAULT_FRAME_COLOR);
  });
});

describe("v118 item 37: project colour dots", () => {
  it("dots show a hand cursor, are no-drag, and a failed open is reported", () => {
    const s = src("ProjectStrip.tsx");
    expect(s).toContain("cursor-pointer");
    expect(s).toContain("[app-region:no-drag]");
    expect(src("project-sidebar/index.tsx")).toContain("Could not open the newest chat of that project.");
  });
});

describe("v119 item 37, updated by v129 (Chasin 12:10): bubbles are per chat colour, click switches chat", () => {
  it("click opens the colour's newest chat; the palette lives in the chat row menu", () => {
    const s = src("ProjectStrip.tsx");
    expect(s).toContain("buildChatColorStrip");
    expect(s).toContain("onClick={() => onOpen(entry.newest)}");
    expect(s).not.toContain("PopoverTrigger");
    const menu = src("ChatOrganiserParts.tsx");
    expect(menu).toContain("FRAME_COLOR_PRESETS");
    expect(menu).toContain("setTaskFrameColor(chatColorKey, preset.hex)");
    expect(menu).toContain('type="color"');
    expect(menu).toContain("spark-chat-colour-menu");
  });
  it("keeps v118 looks and the Alt+1..8 switch with its failure message", () => {
    const s = src("ProjectStrip.tsx");
    expect(s).toContain("cursor-pointer");
    expect(s).toContain("[app-region:no-drag]");
    expect(s).toContain("stripShortcutIndex");
    expect(s).toContain("onOpen(entries[i].newest)");
    expect(s).toContain("spark-strip-remove-colour");
    expect(src("project-sidebar/index.tsx")).toContain("Could not open the newest chat of that project.");
  });
});

describe("v120: per-action checkpoints surface in the undo dialog", () => {
  it("the protocol carries checkpoints in the preview and afterCheckpointId in apply", () => {
    const transport = readFileSync(new URL("../../../packages/shared/src/zcode-protocol-v4/transport.ts", import.meta.url), "utf8");
    expect(transport).toContain("v4ConversationFileRewindCheckpointSchema");
    expect(transport).toContain("checkpoints: z.array(v4ConversationFileRewindCheckpointSchema).optional()");
    const command = readFileSync(new URL("../../../packages/shared/src/zcode-protocol-v4/command.ts", import.meta.url), "utf8");
    expect(command).toContain("afterCheckpointId: z.string().min(1).optional()");
  });
  it("the runtime slices by checkpoint id and lists the turn checkpoints", () => {
    const s = readFileSync(new URL("../../../apps/spark-cli/packages/core/src/runtime/methods/file-rewind.ts", import.meta.url), "utf8");
    expect(s).toContain("undoAfterCheckpointId");
    expect(s).toContain("effectiveArtifacts = cut >= 0 ? artifacts.slice(cut + 1) : [];");
    expect(s).toContain("checkpoints: listedCheckpoints");
    const handler = readFileSync(new URL("../../../apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/handlers/file-rewind.ts", import.meta.url), "utf8");
    expect(handler).toContain("undoAfterCheckpointId: afterCheckpointId");
  });
  it("the dialog offers undo after a step and the pane sends afterCheckpointId", () => {
    const dialog = src("v4/ConversationFileRewindDialog.tsx");
    expect(dialog).toContain("groupCheckpointsIntoSteps");
    expect(dialog).toContain("Undo after this step");
    expect(dialog).toContain("spark-rewind-steps");
    // v124 restore-with-choice: files-only passes rollbackConversation=false, files+chat passes true.
    expect(dialog).toContain(
      "onApplyAfterCheckpoint?.(steps[confirmStep]!.anchorCheckpointId, false)",
    );
    expect(dialog).toContain(
      "onApplyAfterCheckpoint?.(steps[confirmStep]!.anchorCheckpointId, true)",
    );
    const pane = src("v4/SessionPane.tsx");
    expect(pane).toContain("{ target, ...(afterCheckpointId ? { afterCheckpointId } : {})");
    const panel = src("v4/ConversationFileSummaryPanel.tsx");
    // v124: the panel forwards the checkpoint id and the files-and-chat choice.
    expect(panel).toContain("context.applyFileRewind(");
    expect(panel).toContain("checkpointId,");
    expect(panel).toContain("rollbackConversation === true");
  });
});

describe("v127 laptop bug batch", () => {
  it("bug 1: the colour bubble strip shows with a single project", () => {
    const s = src("ProjectStrip.tsx");
    expect(s).not.toContain("entries.length < 2");
    expect(s).toContain("entries.length < 1");
  });
  it("bug 2: the palette ring updates in the click handler, not after a store round-trip", () => {
    const s = src("SidebarWorkspaceMenu.tsx");
    expect(s).toContain("setCurrent(preset.hex)");
    // v129: the palette moved to the chat row menu; its swatch ring still updates in the click handler.
    const menu = src("ChatOrganiserParts.tsx");
    expect(menu).toContain("bump((n) => n + 1);");
  });
  it("bug 3: Open beside hides only when the chat is really on screen", () => {
    const s = src("project-sidebar/ProjectTaskRows.tsx");
    expect(s).not.toContain("openBeside && !isActive");
    expect(s).toContain("openBeside && !onScreen");
    expect(s).toContain("buildWorkbenchSessionKey");
  });
  it("bug 4: rename exists for chat groups (tag menu) and projects (row menu)", () => {
    expect(src("project-sidebar/ProjectTaskRows.tsx")).toContain("task-group-tag-rename");
    expect(src("project-sidebar/ProjectNodeContent.tsx")).toContain("project-rename-input");
    expect(src("project-sidebar/ProjectSidebarNode.tsx")).toContain("onRename");
    const en = src("i18n/locales/en-US.ts");
    expect(en).toContain('"taskGroup.renameGroup"');
    expect(en).toContain('"project.rename"');
  });
});
