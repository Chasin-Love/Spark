import { mkdtemp, readFile, readdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { writeTaskTrashExport } from "../src/session/taskTrashExport.js";

// Spark item 20: Delete = safe copy first, then hide. Invented rows are TEST DATA.
const read = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

describe("task delete keeps a copy in trash", () => {
  it("writes the full snapshot to <config>/trash and restores byte for byte", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-trash-"));
    const snapshot = { messages: [{ id: "m1", text: "TEST DATA hello" }, { id: "m2", text: "second" }] };
    const file = await writeTaskTrashExport({
      configDir: dir,
      params: { taskId: "task-1", workspacePath: "/w" },
      snapshot,
    });
    expect(file).toContain(join(dir, "trash"));
    const saved = JSON.parse(await readFile(file!, "utf8"));
    expect(saved.snapshot).toEqual(snapshot);
    expect(saved.params.taskId).toBe("task-1");
    await rm(dir, { recursive: true });
  });

  it("two deletes of the same task never overwrite each other", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-trash-"));
    const base = { configDir: dir, params: { taskId: "t", workspacePath: "/w" }, snapshot: { a: 1 } };
    await writeTaskTrashExport({ ...base, now: new Date("2026-01-01T00:00:00.000Z") });
    await writeTaskTrashExport({ ...base, now: new Date("2026-01-01T00:00:01.000Z") });
    expect((await readdir(join(dir, "trash"))).length).toBe(2);
    await rm(dir, { recursive: true });
  });

  it("refuses (throws) when the copy cannot be written, so the delete is refused", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-trash-"));
    await writeFile(join(dir, "trash"), "i am a file, not a folder");
    await expect(
      writeTaskTrashExport({ configDir: dir, params: { taskId: "t", workspacePath: "/w" }, snapshot: { a: 1 } }),
    ).rejects.toThrow();
    await rm(dir, { recursive: true });
  });

  it("nothing to save for a task with no snapshot", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-trash-"));
    expect(await writeTaskTrashExport({ configDir: dir, params: { taskId: "t", workspacePath: "/w" }, snapshot: null })).toBeNull();
    await rm(dir, { recursive: true });
  });

  it("adapter copies BEFORE it tombstones, in delete, delete-archived and the batch", () => {
    const src = read("services/src/spark-agent/sparkTaskServiceAdapter.ts");
    const check = (needle: string, repo: string) => {
      const start = src.indexOf(needle);
      expect(start).toBeGreaterThan(0);
      const body = src.slice(start, start + 900);
      expect(body.indexOf("exportTaskToTrash")).toBeGreaterThan(-1);
      expect(body.indexOf("exportTaskToTrash")).toBeLessThan(body.indexOf(repo));
    };
    check("async deleteTask(params)", "mutateSessionFacts");
    check("async deleteArchivedTask(params)", "taskIndexRepo.deleteArchivedTask(params)");
    check("const target = {\n          workspacePath: params.workspacePath", "taskIndexRepo.deleteArchivedTask(target)");
  });

  it("UI: Delete sits next to Archive, asks first, and archive still works", () => {
    const menu = read("ui/src/project-sidebar/grouped/task-context-menu-content.tsx");
    expect(menu).toContain('id: "taskList.delete"');
    expect(menu).toContain('id: "taskList.archive"');
    const view = read("ui/src/project-sidebar/TaskGroupedView.tsx");
    const d = view.indexOf("onDeleteTask: (task: ProjectTask)");
    expect(d).toBeGreaterThan(0);
    const body = view.slice(d, d + 700);
    expect(body.indexOf("confirmDialog(")).toBeGreaterThan(-1);
    expect(body.indexOf("confirmDialog(")).toBeLessThan(body.indexOf('kind: "delete"'));
    expect(view).toContain('kind: "archive", archived: true');
    const en = read("ui/src/i18n/locales/en-US.ts");
    expect(en).toContain("NOT erased");
  });

  it("active task: its state is cleared like archive does", () => {
    const view = read("ui/src/project-sidebar/TaskGroupedView.tsx");
    expect(view).toContain('mutation.kind === "delete"');
  });
});
