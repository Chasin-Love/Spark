import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { readAtomicTarget, recoverAtomicTargetSync } from "../src/plugins/atomic-directory.js";

/** A nonexistent process number: the liveness check returns ESRCH, and the transaction treats it as held by nobody. */
const DEAD_OWNER_PID = 2 ** 31 - 2;
const TRANSACTION_ID = "transaction";
const MARKER = "generation.txt";

type Transaction = "none" | "v1" | "standalone" | "coordinated" | "committed";
interface AtomicCase {
  transaction: Transaction;
  live: boolean;
  hadTarget: boolean;
  target: boolean;
  backup: boolean;
}

const cases: AtomicCase[] = [];
for (const transaction of ["none", "v1", "standalone", "coordinated", "committed"] as const)
  for (const live of transaction === "none" || transaction === "v1" ? [false] : [false, true])
    for (const hadTarget of transaction === "none" || transaction === "v1"
      ? [false]
      : [false, true])
      for (const target of [false, true])
        for (const backup of [false, true])
          cases.push({ transaction, live, hadTarget, target, backup });

const root = await mkdtemp(join(tmpdir(), "plugin-atomic-state-"));
afterAll(() => rm(root, { recursive: true, force: true }));

async function generation(path: string): Promise<string> {
  return readFile(join(path, MARKER), "utf8").catch(() => "none");
}

it("enumerates every transaction state", () => {
  expect(cases).toHaveLength(56);
});

// Before the fix, the sync recovery entry and the async read-only entry each wrote their own judgment; under the same disk state they read a different generation or stability.
it.each(cases)(
  "both entries agree on the committed generation: %o",
  async ({ transaction, live, hadTarget, target, backup }) => {
    const parent = await mkdtemp(join(root, "case-"));
    const targetPath = join(parent, "plugin");
    const backupPath = join(parent, ".plugin.backup");
    const authorityPath = join(parent, "installed.json");
    for (const [exists, path, name] of [
      [target, targetPath, "target"],
      [backup, backupPath, "backup"],
    ] as const) {
      if (!exists) continue;
      await mkdir(path);
      await writeFile(join(path, MARKER), name);
    }
    const coordinated = transaction === "coordinated" || transaction === "committed";
    await writeFile(
      authorityPath,
      JSON.stringify({
        plugins: transaction === "committed" ? [{ cacheTransactionId: TRANSACTION_ID }] : [],
      }),
    );
    if (transaction !== "none")
      await writeFile(
        join(parent, ".plugin.transaction.json"),
        JSON.stringify(
          transaction === "v1"
            ? { version: 1, stageName: ".plugin.stage-old" }
            : {
                version: 2,
                stageName: ".plugin.stage-old",
                transactionId: TRANSACTION_ID,
                ownerId: "other-process",
                // The parent process is definitely alive; use it to simulate another process that is still writing.
                ownerPid: live ? process.ppid : DEAD_OWNER_PID,
                hadTarget,
                mode: coordinated ? "coordinated" : "standalone",
                ...(coordinated ? { authorityPath } : {}),
              },
        ),
      );

    const view = await readAtomicTarget(targetPath);
    const read = await generation(view.path);
    const before = await generation(targetPath);
    const recovered = await generation(recoverAtomicTargetSync(targetPath));
    expect(read).toBe(recovered);
    if (live) {
      // A writer still exists: only when committed and reading target can it serve as the execution root.
      expect(view.stable).toBe(transaction === "committed" && view.path === targetPath);
    } else {
      // Held by nobody: when recovery does not need to move target, the reader should also treat target as stable.
      expect(view.stable).toBe(recovered === before);
    }
  },
);
