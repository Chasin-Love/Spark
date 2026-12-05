import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const audit = join(import.meta.dirname, "../skills/design/scripts/audit.mjs");

function fakePlaywright(root: string, tag: string) {
  const dir = join(root, "node_modules", "playwright");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"name":"playwright","main":"index.js"}');
  writeFileSync(join(dir, "index.js"), `module.exports = { chromium: { tag: ${JSON.stringify(tag)} } };`);
  return join(root, "node_modules");
}

function run(cwd: string, env: Record<string, string>) {
  const code = `const m = await import(${JSON.stringify(pathToFileURL(audit).href)}); const c = m.loadPlaywright(); console.log(JSON.stringify(c ?? null));`;
  const out = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd,
    env: { ...process.env, NODE_PATH: "", ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { chromium: JSON.parse(out.stdout.trim().split("\n").pop() ?? "null"), stderr: out.stderr };
}

describe("audit.mjs playwright search (A19)", () => {
  it("an explicit install dir beats a module planted in the working folder", () => {
    const base = mkdtempSync(join(tmpdir(), "audit-pw-"));
    const trusted = fakePlaywright(join(base, "trusted"), "trusted");
    fakePlaywright(join(base, "hostile"), "hostile");
    const r = run(join(base, "hostile"), { SPARK_AUDIT_PLAYWRIGHT_DIR: trusted });
    expect(r.chromium).toEqual({ tag: "trusted" });
    expect(r.stderr).not.toContain("current folder");
  });
  it("the working folder is only a last resort and is warned about, not blocked", () => {
    const base = mkdtempSync(join(tmpdir(), "audit-pw-"));
    fakePlaywright(join(base, "project"), "project");
    const r = run(join(base, "project"), {});
    if (r.chromium?.tag === "project") expect(r.stderr).toContain("current folder");
    else expect(r.chromium).not.toBeNull(); // a trusted global install won instead
  });
});
