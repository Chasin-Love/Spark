import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listTaskTrashExports, purgeTaskTrashExports, writeTaskTrashExport } from "../src/session/taskTrashExport.js";

// v132 (Chasin 1:49 PM): "Recently deleted" had no way to erase the backups. Invented rows are TEST DATA.
describe("Empty trash", () => {
  it("erases every backup copy, leaves foreign files alone, and the list is empty afterwards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-empty-trash-"));
    for (const [id, at] of [["t1", "2026-01-01T00:00:00.000Z"], ["t2", "2026-02-01T00:00:00.000Z"]] as const)
      await writeTaskTrashExport({
        configDir: dir,
        params: { taskId: id, workspacePath: "/w" },
        snapshot: { meta: { title: `TEST DATA ${id}` }, messages: [] },
        now: new Date(at),
      });
    await writeFile(join(dir, "trash", "notes.txt"), "foreign");
    expect((await listTaskTrashExports(dir)).length).toBe(2);
    const result = await purgeTaskTrashExports(dir);
    expect(result).toEqual({ removed: 2, failed: 0 });
    expect(await listTaskTrashExports(dir)).toEqual([]);
    expect(await readdir(join(dir, "trash"))).toEqual(["notes.txt"]);
    await rm(dir, { recursive: true, force: true });
  });
  it("a missing trash folder is not an error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-empty-trash-"));
    expect(await purgeTaskTrashExports(dir)).toEqual({ removed: 0, failed: 0 });
    await mkdir(join(dir, "trash"));
    expect(await purgeTaskTrashExports(dir)).toEqual({ removed: 0, failed: 0 });
  });
  it("both task-service adapters expose emptyTrash through the same helper", () => {
    for (const f of ["spark-agent/sparkTaskServiceAdapter.ts", "forge-agent/forgeTaskServiceAdapter.ts"]) {
      const src = readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
      expect(src).toContain("async emptyTrash()");
      expect(src).toContain("purgeTaskTrashExports(getAppConfigDir())");
    }
  });
});
