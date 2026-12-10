import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isSafeTrashFileName,
  listTaskTrashExports,
  readTaskTrashEntry,
  writeTaskTrashExport,
} from "../src/session/taskTrashExport.js";
import { TaskIndexRepo } from "../src/session/taskIndexRepo.js";

// Spark item 23: Recently deleted + Restore. Invented rows are TEST DATA.
const read = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

describe("trash listing", () => {
  it("lists exports newest first with title, count and ids", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-restore-"));
    const mk = (taskId: string, at: string, title: string, n: number) =>
      writeTaskTrashExport({
        configDir: dir,
        params: { taskId, workspacePath: "/w" },
        snapshot: { meta: { title }, messages: Array.from({ length: n }, (_, i) => ({ id: i })) },
        now: new Date(at),
      });
    await mk("t-old", "2026-01-01T00:00:00.000Z", "TEST DATA old", 2);
    await mk("t-new", "2026-02-01T00:00:00.000Z", "TEST DATA new", 5);
    const list = await listTaskTrashExports(dir);
    expect(list.map((e) => e.taskId)).toEqual(["t-new", "t-old"]);
    expect(list[0]).toMatchObject({ title: "TEST DATA new", messageCount: 5, workspacePath: "/w" });
    await rm(dir, { recursive: true });
  });

  it("skips junk and never deletes it; missing folder is an empty list", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spark-restore-"));
    expect(await listTaskTrashExports(dir)).toEqual([]);
    await mkdir(join(dir, "trash"));
    await writeFile(join(dir, "trash", "notes.txt"), "x");
    await writeFile(join(dir, "trash", "2026-01-01T00-00-00-000Z-bad.json"), "{not json");
    expect(await listTaskTrashExports(dir)).toEqual([]);
    expect((await readdir(join(dir, "trash"))).length).toBe(2);
    await rm(dir, { recursive: true });
  });

  it("rejects file names that could escape the trash folder", async () => {
    for (const bad of ["../x.json", "a/b.json", "..\\x.json", "", "x.txt", "/etc/passwd", 5, null])
      expect(isSafeTrashFileName(bad)).toBe(false);
    expect(isSafeTrashFileName("2026-01-01T00-00-00-000Z-task_1.json")).toBe(true);
    const dir = await mkdtemp(join(tmpdir(), "spark-restore-"));
    expect(await readTaskTrashEntry(dir, "../../etc/passwd")).toBeNull();
    await rm(dir, { recursive: true });
  });
});

describe("index restore", () => {
  const target = { workspacePath: "/w", taskId: "t1" };
  async function repoWithDeletedTask() {
    const dir = await mkdtemp(join(tmpdir(), "spark-restore-"));
    const repo = new TaskIndexRepo(undefined, "remote-test", join(dir, "tasks.db"));
    await repo.applyCliFacts({
      meta: {
        taskId: "t1",
        title: "TEST DATA task",
        workspacePath: "/w",
        createdAt: 1,
        updatedAt: 2,
        mode: "default",
        provider: "glm",
        traceId: "tr-1",
      } as never,
    });
    await repo.applyCliDeletion(target);
    return { dir, repo };
  }

  it("brings a deleted task back and clears the delete hand-off", async () => {
    const { dir, repo } = await repoWithDeletedTask();
    expect(await repo.listDeletedTaskIds({ workspacePath: "/w" })).toEqual(["t1"]);
    (repo as unknown as { getDatabase(): { prepare(s: string): { run(...a: unknown[]): unknown } } }).getDatabase().prepare("UPDATE tasks SET handoff_pending=1 WHERE task_id='t1'").run();
    const meta = await repo.restoreDeletedTask(target);
    expect(meta?.taskId).toBe("t1");
    expect(await repo.listDeletedTaskIds({ workspacePath: "/w" })).toEqual([]);
    const dbq = (repo as unknown as { getDatabase(): { prepare(s: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).getDatabase();
    expect(dbq.prepare("SELECT deleted, cli_deleted, handoff_pending & 1 AS h FROM tasks WHERE task_id='t1'").get()).toEqual({ deleted: 0, cli_deleted: 0, h: 0 });
    repo.close();
    await rm(dir, { recursive: true });
  });

  it("is a no-op for a task that is not deleted", async () => {
    const { dir, repo } = await repoWithDeletedTask();
    await repo.restoreDeletedTask(target);
    expect(await repo.restoreDeletedTask(target)).toBeNull();
    repo.close();
    await rm(dir, { recursive: true });
  });

  it("refuses a permanently purged task (data is gone)", async () => {
    const { dir, repo } = await repoWithDeletedTask();
    const anyRepo = repo as unknown as { getDatabase(): { prepare(s: string): { run(...a: unknown[]): unknown } } };
    anyRepo
      .getDatabase()
      .prepare("INSERT INTO task_purge VALUES(?,?,'deleted')")
      .run("/w", "t1");
    expect(await repo.restoreDeletedTask(target)).toBeNull();
    repo.close();
    await rm(dir, { recursive: true });
  });
});

describe("wiring", () => {
  it("adapter exposes list and restore, restore clears the CLI mark BEFORE the index and never deletes the backup", () => {
    const src = read("services/src/spark-agent/sparkTaskServiceAdapter.ts");
    const start = src.indexOf("async restoreTrashedTask(params)");
    expect(start).toBeGreaterThan(0);
    const body = src.slice(start, start + 2600);
    expect(body.indexOf("restoreSessions(")).toBeGreaterThan(-1);
    expect(body.indexOf("restoreSessions(")).toBeLessThan(body.indexOf("restoreDeletedTask"));
    expect(body).not.toMatch(/unlink|rm\(|rmSync|rename/);
    expect(src).toContain("async listTrashedTasks()");
  });
  it("CLI exposes the restore method through the agent service and server", () => {
    expect(read("shared/src/forge-protocol-v4/transport.ts")).toContain("v4/storage/sessionData/restore");
    expect(read("services/src/spark-agent/sparkAgentService.ts")).toContain("V4_METHODS.sessionRestore");
    expect(read("../apps/spark-cli/packages/bootstrap/src/forge-protocol/server.ts")).toContain(
      "V4_METHODS.sessionRestore",
    );
  });
});
