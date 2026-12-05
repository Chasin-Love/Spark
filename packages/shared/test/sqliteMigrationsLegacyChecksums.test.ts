import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sqliteMigrations } from "../src/sqlite-migrations/index.js";

const checksum = (sql: string) => createHash("sha256").update(sql.trim()).digest("hex");

// The original published text and a later drifted text that creates the same schema.
const OLD_SQL = "create table widget (id integer primary key, name text);";
const NEW_SQL =
  "create table widget (id integer primary key, name text);\n-- comment drifted in a pre-rename build";

const driftedMigration = (legacyChecksums?: readonly string[]) => [
  {
    id: "0001_widget",
    appVersion: "1.0.0",
    sql: NEW_SQL,
    touchedTables: ["widget"],
    legacyChecksums,
  },
];

describe("sqliteMigrations legacy checksum aliases", () => {
  let db: DatabaseSync;
  let backupDir: string;

  const options = () => ({
    database: "test-widget",
    backupDirectories: [backupDir],
  });

  beforeEach(() => {
    backupDir = mkdtempSync(join(tmpdir(), "sqlite-migrations-legacy-"));
    db = new DatabaseSync(":memory:");
  });

  afterEach(() => {
    db.close();
    rmSync(backupDir, { recursive: true, force: true });
  });

  async function applyOriginalText() {
    await sqliteMigrations.migrate(
      db,
      [
        {
          id: "0001_widget",
          appVersion: "1.0.0",
          sql: OLD_SQL,
          touchedTables: ["widget"],
        },
      ],
      options(),
    );
    db.prepare("insert into widget (name) values (?)").run("kept");
  }

  it("rejects drifted SQL without an alias, leaving data untouched", async () => {
    await applyOriginalText();
    await expect(sqliteMigrations.migrate(db, driftedMigration(), options())).rejects.toThrow(
      /checksum mismatch/i,
    );
    expect(db.prepare("select name from widget").all()).toEqual([{ name: "kept" }]);
  });

  it("accepts a recorded legacy checksum, never re-runs, and leaves the ledger untouched", async () => {
    await applyOriginalText();
    const result = await sqliteMigrations.migrate(
      db,
      driftedMigration([checksum(OLD_SQL)]),
      options(),
    );
    expect(result.applied).toEqual([]);
    const row = db
      .prepare("select checksum from schema_migration where id = ?")
      .get("0001_widget");
    expect(row.checksum).toBe(checksum(OLD_SQL));
    expect(db.prepare("select name from widget").all()).toEqual([{ name: "kept" }]);
  });
});
