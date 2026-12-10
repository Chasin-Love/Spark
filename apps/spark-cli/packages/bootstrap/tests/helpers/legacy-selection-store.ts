import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import { SESSION_ENTRY_MODEL_SELECTION, type SessionId } from "@spark/contracts";

/** Old data must be seeded from disk; the new-version writer wraps new fields and cannot be used to fake a pre-upgrade state. */
export async function createLegacySelectionStoreFixture() {
  const root = await mkdtemp(join(tmpdir(), "app-legacy-selection-"));
  const dbPath = join(root, "sessions.sqlite");
  let store = await createSqliteSessionStore({ dbPath });
  const db = new DatabaseSync(dbPath);
  return {
    get store() {
      return store;
    },
    async seedLegacy(sessionID: SessionId, data: unknown) {
      db.prepare(
        "insert into session_entry(id, session_id, type, time_created, time_updated, data) values(?,?,?,?,?,?)",
      ).run(
        `${sessionID}:runtime-model-selection`,
        sessionID,
        SESSION_ENTRY_MODEL_SELECTION,
        2,
        2,
        JSON.stringify(data),
      );
      // Todo109: after seeding the old format, close and reopen; the migration must be triggered by the startup gate, no longer backfilled by resume.
      store.close();
      db.exec("DELETE FROM schema_migration WHERE id='0020_provider_model_selection'");
      store = await createSqliteSessionStore({ dbPath });
    },
    async dispose() {
      db.close();
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
