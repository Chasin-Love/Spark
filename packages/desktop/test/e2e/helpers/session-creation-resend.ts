import assert from "node:assert/strict";
import { readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CommandEnvelope } from "@spark/shared/zcode-protocol-v4";
import { getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { createWorkerSelectionIntegration } from "#e2e/helpers/worker-selection-integration";

/** Call only after Electron has fully exited; the real CLI exits immediately after persisting admission, and relying on a delay to hit the window is forbidden. */
export async function admitCreateBeforeExit(envelope: CommandEnvelope, workspacePath: string) {
  const { homeDir } = getE2EAppDataPaths();
  const receiptPath = join(homeDir, "sid-admission-exit.json");
  const preloadPath = join(homeDir, "sid-admission-exit.mjs");
  // Only the test child process loads this shim. The original exits after the SQLite write completes; no forged session/input or ACK.
  // Writing the marker synchronously at the fault point proves the exit happens exactly after durable admission; no async execution window may be introduced.
  await writeFile(
    preloadPath,
    `
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function(sql) {
  const database = this;
  const statement = prepare.call(database, sql);
  if (/insert\\s+into\\s+session_input\\s*\\(/i.test(sql)) {
    const run = statement.run;
    statement.run = function(...args) {
      const result = run.apply(this, args);
      if (args[0] === ${JSON.stringify(`queue_${envelope.commandId}`)}) {
        if (database.isTransaction) throw new Error("SID fixture requires committed admission");
        writeFileSync(${JSON.stringify(receiptPath)}, JSON.stringify({ inputId: args[0], sessionId: args[1], committed: true }));
        process.exit(86);
      }
      return result;
    };
  }
  return statement;
};
`,
  );
  const configPath = join(homeDir, ".spark/cli/config.json");
  const originalConfig = await readFile(configPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const host = await createWorkerSelectionIntegration("", {
    workspacePath,
    cliNodeArgs: ["--import", preloadPath],
  });
  try {
    await host.agent.sendConversationCommandV4({ workspacePath, projectId: null, envelope }).then(
      () => assert.fail("CLI should exit before createSession ACK"),
      () => {},
    );
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    const database = new DatabaseSync(join(homeDir, ".spark/cli/db/db.sqlite"), { readOnly: true });
    try {
      const input = database.prepare("SELECT * FROM session_input WHERE id=?").get(receipt.inputId);
      assert.equal(input?.status, "admitted");
      assert.equal(
        database
          .prepare("SELECT count(*) AS n FROM message WHERE session_id=?")
          .get(receipt.sessionId)?.n,
        0,
      );
      assert.ok(database.prepare("SELECT id FROM session WHERE id=?").get(receipt.sessionId));
      return receipt;
    } finally {
      database.close();
    }
  } finally {
    await host.dispose();
    if (originalConfig) await writeFile(configPath, originalConfig);
    else await rm(configPath, { force: true });
  }
}
