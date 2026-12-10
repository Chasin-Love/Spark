// @vitest-environment jsdom
// v131 (Chasin 1:17 PM): he coloured three chats and only two bubbles showed, about 49 s late, and the
// selection ring arrived late too. Root cause: ProjectStrip's strip memo listed the bump SETTER in its
// deps, so a colour write never recomputed the strip; changes only surfaced when the slow task-list poll
// replaced the tasks array. These tests render the real component and assert every update lands in the
// SAME synchronous flush, with no fake timers, no polling interval and no waiting on the task tree.
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectStrip } from "../src/ProjectStrip";
import { chatColorKeyOf, setFrameColorSeparation, setProjectFrameColor, setTaskFrameColor } from "../src/lib/sparkFrameColor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type T = { taskId: string; workspacePath: string; updatedAt: number };
const task = (taskId: string, updatedAt: number): T => ({ taskId, workspacePath: "/p/one", updatedAt });

let root: Root;
let host: HTMLElement;

function mount(tasks: T[], activeTaskId?: string) {
  act(() => {
    root.render(
      <ProjectStrip
        tasks={tasks}
        activeTask={activeTaskId ? tasks.find((x) => x.taskId === activeTaskId) : undefined}
        onOpen={() => undefined}
      />,
    );
  });
}
const bubbles = () => host.querySelectorAll<HTMLButtonElement>("[data-spark-strip-dot]");
const pressed = () => [...bubbles()].filter((b) => b.getAttribute("aria-pressed") === "true");

beforeEach(() => {
  window.localStorage.clear();
  setFrameColorSeparation(true); // the strip stays hidden while colour separation is off
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("v131 instant colour updates (no timers, no poll)", () => {
  it("his exact case: three chats coloured one after another show THREE bubbles immediately", () => {
    const tasks = [task("a", 1), task("b", 2), task("c", 3)];
    mount(tasks);
    expect(bubbles().length).toBe(0);

    act(() => setTaskFrameColor(chatColorKeyOf(tasks[0]), "#afb0cc"));
    expect(bubbles().length).toBe(1);

    act(() => setTaskFrameColor(chatColorKeyOf(tasks[1]), "#9fb8a3"));
    expect(bubbles().length).toBe(2);

    // The third colour used to stay invisible until the next task poll (~49 s).
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[2]), "#c1a5b8"));
    expect(bubbles().length).toBe(3);
    expect([...bubbles()].map((b) => b.getAttribute("data-spark-strip-dot"))).toEqual([
      "#c1a5b8",
      "#9fb8a3",
      "#afb0cc",
    ]);
  });

  it("the ring follows the active chat's colour instantly, and disappears the moment the colour is cleared", () => {
    const tasks = [task("a", 1), task("b", 2)];
    mount(tasks, "a");
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[0]), "#afb0cc"));
    expect(pressed().length).toBe(1);
    expect(pressed()[0].getAttribute("data-spark-strip-dot")).toBe("#afb0cc");

    act(() => setTaskFrameColor(chatColorKeyOf(tasks[0]), null));
    expect(pressed().length).toBe(0);
    expect(bubbles().length).toBe(0);
  });

  it("bug A class: a project colour shows its bubble instantly, not one task-list poll later", () => {
    const tasks = [task("a", 1)];
    mount(tasks);
    act(() => setProjectFrameColor("/p/one", "#d3ba8a"));
    expect(bubbles().length).toBe(1);
    expect(bubbles()[0].getAttribute("data-spark-strip-dot")).toBe("#d3ba8a");

    act(() => setProjectFrameColor("/p/one", "#c1a5b8"));
    expect(bubbles().length).toBe(1);
    expect(bubbles()[0].getAttribute("data-spark-strip-dot")).toBe("#c1a5b8");
  });

  it("recolouring a chat into an existing colour collapses the strip immediately", () => {
    const tasks = [task("a", 1), task("b", 2)];
    mount(tasks);
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[0]), "#afb0cc"));
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[1]), "#9fb8a3"));
    expect(bubbles().length).toBe(2);
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[1]), "#afb0cc"));
    expect(bubbles().length).toBe(1);
  });
});
