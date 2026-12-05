import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getTaskArchiver, registerTaskArchiver, selectClearable } from "../src/lib/sparkTaskArchiveRegistry";
import { FAVOURITES_KEY, dropFavourite, readOrganise, toggleFavourite, updateOrganise } from "../src/lib/sparkChatOrganise";

function installWindow(failWrites: boolean) {
  const data = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (failWrites) throw new Error("blocked");
        data.set(k, v);
      },
    },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

describe("Clear flow", () => {
  beforeEach(() => installWindow(false));
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("archives every clearable chat and Undo restores the same set", async () => {
    const state = new Map<string, boolean>([["a", false], ["b", false], ["c", false], ["fav", false], ["pin", false]]);
    for (const id of state.keys()) registerTaskArchiver(id, async (v) => void state.set(id, v));
    const clearable = selectClearable(
      [{ taskId: "a" }, { taskId: "b" }, { taskId: "c" }, { taskId: "fav" }, { taskId: "pin", pinned: true }],
      ["fav"],
    );
    const done: string[] = [];
    for (const t of clearable) {
      await getTaskArchiver(t.taskId)!(true);
      done.push(t.taskId);
    }
    expect(done).toEqual(["a", "b", "c"]);
    expect(state.get("fav")).toBe(false);
    expect(state.get("pin")).toBe(false);
    for (const id of done) await getTaskArchiver(id)!(false);
    expect([...state.values()].every((v) => v === false)).toBe(true);
  });

  it("one failing chat does not stop the others", async () => {
    const state = new Map<string, boolean>();
    registerTaskArchiver("x1", async () => {
      throw new Error("boom");
    });
    registerTaskArchiver("x2", async (v) => void state.set("x2", v));
    const done: string[] = [];
    for (const id of ["x1", "x2"]) {
      try {
        await getTaskArchiver(id)!(true);
        done.push(id);
      } catch {
        // same as the button: keep going
      }
    }
    expect(done).toEqual(["x2"]);
  });

  it("dropFavourite frees the slot", () => {
    updateOrganise(FAVOURITES_KEY, (o) => toggleFavourite(toggleFavourite(o, "t1"), "t2"));
    expect(readOrganise(FAVOURITES_KEY).favourites).toEqual(["t1", "t2"]);
    dropFavourite("t1");
    expect(readOrganise(FAVOURITES_KEY).favourites).toEqual(["t2"]);
  });
});

describe("organiser with blocked storage", () => {
  beforeEach(() => installWindow(true));
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });
  it("keeps changes in memory", () => {
    updateOrganise("proj", (o) => toggleFavourite(o, "m1"));
    updateOrganise("proj", (o) => toggleFavourite(o, "m2"));
    expect(readOrganise("proj").favourites).toEqual(["m1", "m2"]);
  });
});
