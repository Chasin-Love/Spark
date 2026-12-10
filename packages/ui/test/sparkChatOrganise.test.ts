import { describe, expect, it } from "vitest";
import {
  addFolder, deleteFolder, groupTasks, moveToFolder, parseOrganiseStore, renameFolder, toggleFavourite, toggleFolder,
  EMPTY_ORGANISE,
} from "../src/lib/sparkChatOrganise";

const t = (id: string) => ({ taskId: id });
describe("chat favourites and folders", () => {
  it("adds, renames and toggles folders", () => {
    const { next, id } = addFolder(EMPTY_ORGANISE, "  ");
    expect(next.folders[0]).toEqual({ id, name: "New folder", open: true });
    expect(renameFolder(next, id, "Bugs").folders[0].name).toBe("Bugs");
    expect(renameFolder(next, id, "  ").folders[0].name).toBe("New folder");
    expect(toggleFolder(next, id).folders[0].open).toBe(false);
  });
  it("moves chats into a folder and out again, and deleting a folder keeps the chats", () => {
    let { next: o, id } = addFolder(EMPTY_ORGANISE, "Bugs");
    o = moveToFolder(o, "a", id);
    expect(groupTasks([t("a"), t("b")], o).byFolder[id].map((x) => x.taskId)).toEqual(["a"]);
    expect(groupTasks([t("a"), t("b")], o).loose.map((x) => x.taskId)).toEqual(["b"]);
    expect(moveToFolder(o, "a", null).assign).toEqual({});
    const d = deleteFolder(o, id);
    expect(d.folders).toEqual([]);
    expect(groupTasks([t("a"), t("b")], d).loose).toHaveLength(2);
  });
  it("moving to an unknown folder puts the chat back in the plain list", () => {
    expect(moveToFolder(EMPTY_ORGANISE, "a", "zzz").assign).toEqual({});
  });
  it("favourites keep order and ignore chats that no longer exist", () => {
    let o = toggleFavourite(EMPTY_ORGANISE, "b");
    o = toggleFavourite(o, "gone");
    o = toggleFavourite(o, "a");
    expect(groupTasks([t("a"), t("b")], o).favourites.map((x) => x.taskId)).toEqual(["b", "a"]);
    expect(toggleFavourite(o, "a").favourites).toEqual(["b", "gone"]);
  });
  it("parses damaged storage safely and drops folder links to missing folders", () => {
    expect(parseOrganiseStore("not json")).toEqual({});
    expect(parseOrganiseStore(null)).toEqual({});
    const s = parseOrganiseStore(JSON.stringify({ p: { folders: [{ id: "f1", name: "X" }], assign: { a: "f1", b: "nope" }, favourites: ["a", 3] } }));
    expect(s.p.assign).toEqual({ a: "f1" });
    expect(s.p.favourites).toEqual(["a"]);
    expect(s.p.folders[0].open).toBe(true);
  });
});
