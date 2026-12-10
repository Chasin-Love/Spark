// @vitest-environment jsdom
// v132 (Chasin 1:43 and 1:45 PM): "Remove colour" on a strip bubble did nothing, and a chat that already had a
// colour would not change to another one. Root causes: (1) the strip bubble can come from a PROJECT colour that
// a chat inherits, and remove only cleared per-chat colours; chat-menu Remove was hidden or a no-op for the
// same chats. (2) Older builds repainted the strip only on the ~49 s task poll (fixed in v131, covered by
// sparkChatColorBubblesInstant). No fake timers, no polling: every assertion runs in the same flush.
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectStrip } from "../src/ProjectStrip";
import {
  chatColorKeyOf,
  readEffectiveChatColor,
  removeChatColour,
  removeTaskFrameColorEverywhere,
  setFrameColorSeparation,
  setProjectFrameColor,
  setTaskFrameColor,
} from "../src/lib/sparkFrameColor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type T = { taskId: string; workspacePath: string; updatedAt: number };
const task = (taskId: string, updatedAt: number): T => ({ taskId, workspacePath: "/p/one", updatedAt });
const tasks = [task("a", 1), task("b", 2), task("c", 3)];

let root: Root;
let host: HTMLElement;
const dots = () => [...host.querySelectorAll<HTMLButtonElement>("[data-spark-strip-dot]")].map((b) => b.getAttribute("data-spark-strip-dot"));

beforeEach(() => {
  window.localStorage.clear();
  setFrameColorSeparation(true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<ProjectStrip tasks={tasks} onOpen={() => undefined} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

describe("v132 remove / replace colour", () => {
  it("strip bubble 'Remove colour' really removes a bubble that comes from a PROJECT colour", () => {
    act(() => setProjectFrameColor("/p/one", "#8fb4e0"));
    expect(dots()).toEqual(["#8fb4e0"]);
    act(() => void removeTaskFrameColorEverywhere("#8fb4e0"));
    expect(dots()).toEqual([]);
  });

  it("the real right-click menu item removes the bubble (project colour and chat colours together)", () => {
    act(() => setProjectFrameColor("/p/one", "#8fb4e0"));
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[1]), "#8fb4e0"));
    expect(dots()).toEqual(["#8fb4e0"]);
    const bubble = host.querySelector<HTMLElement>("[data-spark-strip-dot]")!;
    act(() => {
      bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    });
    const item = document.querySelector<HTMLElement>("[data-testid='spark-strip-remove-colour']");
    expect(item).not.toBeNull();
    act(() => {
      item!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(dots()).toEqual([]);
  });

  it("a chat that already has a colour changes to another colour at once (one bubble, new colour)", () => {
    const key = chatColorKeyOf(tasks[0]);
    act(() => setTaskFrameColor(key, "#8fb4e0"));
    expect(dots()).toEqual(["#8fb4e0"]);
    act(() => setTaskFrameColor(key, "#1c2030"));
    expect(dots()).toEqual(["#1c2030"]);
    expect(readEffectiveChatColor(key)).toBe("#1c2030");
  });

  it("a chat that inherits its project colour can pick another colour and the bubbles follow", () => {
    act(() => setProjectFrameColor("/p/one", "#8fb4e0"));
    act(() => setTaskFrameColor(chatColorKeyOf(tasks[2]), "#1c2030"));
    expect(dots().sort()).toEqual(["#1c2030", "#8fb4e0"]);
  });

  it("chat-menu removeChatColour clears an inherited project colour too, so the colour is really gone", () => {
    const key = chatColorKeyOf(tasks[0]);
    act(() => setProjectFrameColor("/p/one", "#8fb4e0"));
    expect(readEffectiveChatColor(key)).toBe("#8fb4e0");
    act(() => removeChatColour(key));
    expect(readEffectiveChatColor(key)).toBeUndefined();
    expect(dots()).toEqual([]);
  });

  it("removeChatColour on a chat with its own colour clears that chat", () => {
    const key = chatColorKeyOf(tasks[0]);
    act(() => setTaskFrameColor(key, "#9fb8a3"));
    act(() => removeChatColour(key));
    expect(dots()).toEqual([]);
  });
});
