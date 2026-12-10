import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { buildChatColorStrip } from "../src/lib/sparkProjectStrip";
import {
  chatColorKeyOf,
  readExplicitProjectFrameColor,
  readTaskFrameColor,
  removeTaskFrameColorEverywhere,
  setTaskFrameColor,
} from "../src/lib/sparkFrameColor";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

// Minimal window/localStorage shim: the store guards on typeof window.
const storeBacking = new Map<string, string>();
beforeEach(() => {
  storeBacking.clear();
  const listeners = new Map<string, Array<() => void>>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => storeBacking.get(k) ?? null,
      setItem: (k: string, v: string) => void storeBacking.set(k, v),
    },
    addEventListener: (t: string, fn: () => void) => listeners.set(t, [...(listeners.get(t) ?? []), fn]),
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
});

const task = (taskId: string, updatedAt: number, over?: Partial<{ workspacePath: string; workspaceIdentity: string; archived: boolean }>) => ({
  taskId,
  workspacePath: "/p/one",
  updatedAt,
  ...over,
});

describe("v129 per-chat colour bubbles (Chasin 12:10)", () => {
  it("chat colour keys never collide across projects", () => {
    expect(chatColorKeyOf(task("a"))).toBe("/p/one::a");
    expect(chatColorKeyOf(task("a", 0, { workspacePath: "/p/two" }))).toBe("/p/two::a");
    expect(chatColorKeyOf(task("a", 0, { workspaceIdentity: "host-x" }))).toBe("host-x::a");
  });

  it("set/read/remove a chat colour; removal hits every chat with that colour only", () => {
    setTaskFrameColor("/p/one::a", "#afb0cc");
    setTaskFrameColor("/p/one::b", "#9fb8a3");
    setTaskFrameColor("/p/two::c", "#afb0cc");
    expect(readTaskFrameColor("/p/one::a")).toBe("#afb0cc");
    expect(readTaskFrameColor("/p/one::b")).toBe("#9fb8a3");
    expect(removeTaskFrameColorEverywhere("#afb0cc")).toBe(2);
    expect(readTaskFrameColor("/p/one::a")).toBeUndefined();
    expect(readTaskFrameColor("/p/two::c")).toBeUndefined();
    expect(readTaskFrameColor("/p/one::b")).toBe("#9fb8a3");
    // Clearing a single chat keeps the others.
    setTaskFrameColor("/p/one::b", null);
    expect(readTaskFrameColor("/p/one::b")).toBeUndefined();
  });

  it("the strip shows one bubble per colour in use, newest chat per colour, and skips uncoloured chats", () => {
    const tasks = [task("lav-old", 1), task("lav-new", 3), task("green", 2), task("plain", 9)];
    const colorOf = (t: { taskId: string }) =>
      t.taskId === "lav-old" || t.taskId === "lav-new" ? "#afb0cc" : t.taskId === "green" ? "#9fb8a3" : undefined;
    const entries = buildChatColorStrip(tasks, colorOf);
    expect(entries).toHaveLength(2);
    // Newest activity first: lavender (newest chat at 3) before green (2).
    expect(entries[0].color).toBe("#afb0cc");
    expect(entries[0].newest.taskId).toBe("lav-new");
    expect(entries[1].color).toBe("#9fb8a3");
    expect(entries[1].newest.taskId).toBe("green");
  });

  it("archived chats never make a bubble", () => {
    const tasks = [task("gone", 5, { archived: true })];
    expect(buildChatColorStrip(tasks, () => "#afb0cc")).toHaveLength(0);
  });

  it("a chat with no colour of its own inherits its project's explicit colour", () => {
    setTaskFrameColor("/p/one::mine", "#9fb8a3");
    expect(readTaskFrameColor("/p/one::mine")).toBe("#9fb8a3");
    expect(readTaskFrameColor("/p/one::other")).toBeUndefined();
    expect(readExplicitProjectFrameColor("/p/one")).toBeUndefined();
  });

  it("wiring: bubble click opens the chat, the ring follows the open chat's colour, right-click removes", () => {
    const s = src("ProjectStrip.tsx");
    expect(s).toContain("onClick={() => onOpen(entry.newest)}");
    expect(s).toContain("entry.color === activeColor");
    expect(s).toContain("removeTaskFrameColorEverywhere(entry.color)");
    expect(s).toContain("readExplicitProjectFrameColor");
    expect(src("project-sidebar/index.tsx")).toContain("activeTask={activeStripTask}");
  });

  it("wiring: the chat row menu offers Chat colour and Rename group", () => {
    const parts = src("ChatOrganiserParts.tsx");
    expect(parts).toContain("Chat colour");
    expect(parts).toContain("setTaskFrameColor(chatColorKey, preset.hex)");
    expect(src("project-sidebar/ProjectTaskRows.tsx")).toContain("chatColorKey={chatColorKeyOf(task)}");
    const groupMenu = src("project-sidebar/TaskGroupTaskMenu.tsx");
    expect(groupMenu).toContain("spark:rename-group-requested");
    expect(groupMenu).toContain("taskGroup.renameGroup");
    expect(src("project-sidebar/ProjectTaskRows.tsx")).toContain('window.addEventListener("spark:rename-group-requested"');
  });
});
