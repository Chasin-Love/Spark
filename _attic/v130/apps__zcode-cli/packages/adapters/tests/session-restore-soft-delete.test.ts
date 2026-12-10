import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { runSqliteSessionMigrations } from "../src/storage/session-store/migration-runner.js";
import * as sessions from "../src/storage/session-store/repositories/sessions.js";

// Spark item 23: undo of a soft delete. Invented rows are TEST DATA.
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
async function fresh() {
  const db = new DatabaseSync(":memory:");
  dbs.push(db);
  await runSqliteSessionMigrations(db, ":memory:");
  return db;
}
const make = (db: DatabaseSync, id: string) =>
  sessions.createSession(db, {
    id: id as never,
    projectID: "p1" as never,
    slug: id,
    directory: "/w",
    title: `TEST DATA ${id}`,
    version: "1",
  } as never);

describe("restoreSoftDeletedSessions", () => {
  it("clears only the soft-delete mark and keeps the row and its title", async () => {
    const db = await fresh();
    make(db, "s1");
    make(db, "s2");
    sessions.softDeleteSession(db, "s1" as never, 1234);
    const before = db.prepare("select time_deleted from session where id='s1'").get() as { time_deleted: number };
    expect(before.time_deleted).toBe(1234);
    const restored = sessions.restoreSoftDeletedSessions(db, ["s1", "s2", "nope"] as never);
    expect(restored).toEqual(["s1"]); // s2 was never deleted, nope does not exist
    const after = db.prepare("select time_deleted, title from session where id='s1'").get() as {
      time_deleted: number | null;
      title: string;
    };
    expect(after.time_deleted).toBeNull();
    expect(after.title).toBe("TEST DATA s1");
  });

  it("is idempotent: a second restore changes nothing", async () => {
    const db = await fresh();
    make(db, "s1");
    sessions.softDeleteSession(db, "s1" as never, 5);
    expect(sessions.restoreSoftDeletedSessions(db, ["s1"] as never)).toEqual(["s1"]);
    expect(sessions.restoreSoftDeletedSessions(db, ["s1"] as never)).toEqual([]);
  });

  it("does not touch a purged (gone) session", async () => {
    const db = await fresh();
    make(db, "s1");
    sessions.softDeleteSession(db, "s1" as never, 5);
    sessions.purgeSessions(db, ["s1"] as never);
    expect(sessions.restoreSoftDeletedSessions(db, ["s1"] as never)).toEqual([]);
    expect(db.prepare("select count(*) as n from session").get()).toEqual({ n: 0 });
  });
});
