import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Spark item 23: source-level wiring checks (no real render: see unproven list).
const read = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), "utf8");

describe("Recently deleted screen wiring", () => {
  const comp = read("project-sidebar/RecentlyDeletedTasks.tsx");
  it("component lists and restores through the task service, with no delete call", () => {
    expect(comp).toContain("listTrashedTasks");
    expect(comp).toContain("restoreTrashedTask");
    expect(comp).not.toMatch(/deleteTask|deleteArchived|permanentlyDelete/);
  });
  it("only deleted entries get a Restore button", () => {
    expect(comp).toMatch(/item\.status === "deleted"/);
  });
  it("lives in the Archive settings tab under the archive list", () => {
    const page = read("SettingsPage.tsx");
    expect(page.indexOf("<ArchiveManagement />")).toBeGreaterThan(0);
    expect(page.indexOf("<RecentlyDeletedTasks />")).toBeGreaterThan(page.indexOf("<ArchiveManagement />"));
  });
  it("every message id the component uses exists in en-US", () => {
    const en = read("i18n/locales/en-US.ts");
    const ids = [...comp.matchAll(/msg\("([A-Za-z]+)"/g)].map((m) => m[1]);
    ids.push(...[...comp.matchAll(/"(alreadyRestored|purged)"/g)].map((m) => m[1]));
    expect(ids.length).toBeGreaterThan(8);
    for (const id of new Set(ids)) expect(en).toContain(`"recentlyDeleted.${id}"`);
  });
});

// v132: Empty trash button (confirm first) and the plain scope note on the archive list.
describe("Empty trash wiring (v132)", () => {
  const comp = read("project-sidebar/RecentlyDeletedTasks.tsx");
  const en = read("i18n/locales/en-US.ts");
  it("has an Empty trash button that asks for confirmation before calling the service", () => {
    expect(comp).toContain("recently-deleted-empty-trash");
    expect(comp.indexOf("await confirm(")).toBeGreaterThan(0);
    expect(comp.indexOf("await confirm(")).toBeLessThan(comp.indexOf("service.emptyTrash()"));
  });
  it("archive list tells plainly what Permanently delete covers", () => {
    expect(read("project-sidebar/ArchiveManagement.tsx")).toContain("archive-scope-note");
    expect(en).toContain('"archives.scopeNote"');
    expect(en).toContain('"recentlyDeleted.emptyConfirm"');
  });
});

// v132: the X on a chat row archives (it is not Delete); its label must say so.
describe("chat row X label (v132)", () => {
  it("X button is labelled as Archive, and the key exists", () => {
    expect(read("project-sidebar/grouped/task-row.tsx")).toContain('id: "taskList.closeIsArchive"');
    expect(read("i18n/locales/en-US.ts")).toContain('"taskList.closeIsArchive"');
  });
});
