import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

describe("PLM-UI-SESSION-READY plugin cold recovery", () => {
  it("waits for session readiness and opens once without reload", async () => {
    const repo = resolve(process.cwd(), "../..");
    const artifacts =
      process.env.SPARK_E2E_ARTIFACT_DIR ?? join(repo, "packages/desktop/.e2e-artifacts");
    await mkdir(artifacts, { recursive: true });
    const output = await mkdtemp(join(artifacts, "plugin-ui-session-ready-"));
    let stdout = "";
    let stderr = "";
    try {
      // The same real Electron / Agent / MCP assertions; the formal suite does not get a second near-copy implementation.
      // WDIO onPrepare already built and validated the current Agent; rebuilding would exhaust the outer case's budget and mask the actual assertion.
      ({ stdout, stderr } = await exec(
        process.execPath,
        [
          join(repo, "packages/desktop/scripts/mcp-apps-host-e2e.mjs"),
          "--session-ready-only",
          "--reuse-agent-build",
          "--output-dir",
          output,
        ],
        { cwd: repo, timeout: 100_000, maxBuffer: 8 * 1024 * 1024 },
      ));
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string };
      stdout = failure.stdout ?? "";
      stderr = failure.stderr ?? "";
      throw error;
    } finally {
      await writeFile(join(output, "runner.log"), stdout + stderr);
    }
    // Neither a successful build nor zero collection counts as a regression pass; the result after this case completes must be read.
    const result = JSON.parse(await readFile(join(output, "session-ready-results.json"), "utf8"));
    assert.equal(result.caseId, "PLM-UI-SESSION-READY");
    assert.equal(result.checks.length, 1);
    assert.equal(
      result.checks[0].name,
      "cold session restore and App opening share readiness without reload",
    );
  });
});
