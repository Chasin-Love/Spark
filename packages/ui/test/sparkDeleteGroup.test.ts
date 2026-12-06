import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CRON_DEFAULT_GROUP_ID } from "@spark/shared";
import { emptyUserGroupIds } from "../src/lib/sparkEmptyGroups";

// v133 (Chasin 2:04 PM): several empty "New group" rows and no way to delete them. The delete itself is the existing
// ungroup command (removes the group, chats become ungrouped, nothing deleted); v133 makes it findable and adds
// "Delete all empty groups". No timers.
const read = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), "utf8");
const g = (id: string, n: number) => ({ type: "group", group: { id }, tasks: Array.from({ length: n }, () => ({})) });

describe("emptyUserGroupIds", () => {
  it("lists only user groups with 0 chats, skips groups with chats, loose tasks and the scheduled group", () => {
    const view = { nodes: [g("a", 0), g("b", 2), { type: "task" }, g("c", 0), g(CRON_DEFAULT_GROUP_ID, 0)] };
    expect(emptyUserGroupIds(view)).toEqual(["a", "c"]);
  });
  it("returns nothing when no group is empty", () => {
    expect(emptyUserGroupIds({ nodes: [g("a", 1)] })).toEqual([]);
  });
});

describe("Delete group wiring", () => {
  const en = read("i18n/locales/en-US.ts");
  it("menu item says Delete group and chats stay; Delete all empty groups exists in both menus", () => {
    expect(en).toContain('"taskGroup.ungroup": "Delete group (chats stay)"');
    for (const f of ["project-sidebar/grouped/group-item.tsx", "project-sidebar/grouped/sticky-group-header.tsx"]) {
      expect(read(f)).toContain("taskGroup.deleteEmpty");
    }
  });
  it("a group with chats asks for confirmation before ungrouping; bulk delete always confirms", () => {
    const v = read("project-sidebar/TaskGroupedView.tsx");
    expect(v.indexOf('"task-group-delete"')).toBeGreaterThan(0);
    expect(v.indexOf('"task-group-delete"')).toBeLessThan(v.indexOf("await organization.ungroup(id)"));
    expect(v.indexOf('"task-group-delete-empty"')).toBeLessThan(v.indexOf("for (const id of ids) await organization.ungroup(id)"));
  });
  it("every new message id exists", () => {
    for (const id of ["deleteEmpty", "deleteConfirmTitle", "deleteConfirmBody", "deleteEmptyTitle", "deleteEmptyBody"])
      expect(en).toContain(`"taskGroup.${id}"`);
  });
});
