import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastGoodConfigPath, loadFileConfig } from "../src/config/file-config.adapter.js";

// Spark: a config file that becomes unreadable must not silently reset the user's settings.
describe("config file last-good copy", () => {
  it("keeps a copy of a readable config and falls back to it when the file is broken", async () => {
    const root = await mkdtemp(join(tmpdir(), "spark-last-good-"));
    const path = join(root, "config.json");
    try {
      await writeFile(path, JSON.stringify({ model: { default: "my-model" } }), "utf-8");
      const first = loadFileConfig(path);
      expect(first.loaded).toBe(true);
      expect(first.diagnostics).toEqual([]);
      expect(JSON.parse(await readFile(lastGoodConfigPath(path), "utf-8"))).toEqual({
        model: { default: "my-model" },
      });

      await writeFile(path, "{ this is not json", "utf-8");
      const broken = loadFileConfig(path);
      expect(broken.loaded).toBe(true);
      expect(broken.config).toEqual(first.config);
      expect(broken.diagnostics).toHaveLength(1);
      expect(broken.diagnostics[0]).toMatchObject({ code: "config_file_invalid", severity: "warning" });
      expect(broken.diagnostics[0]?.message).toContain("last readable copy");
      // The broken file is left alone so the user can look at it.
      expect(await readFile(path, "utf-8")).toBe("{ this is not json");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("still reports a plain error when there is no earlier good copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "spark-last-good-none-"));
    const path = join(root, "config.json");
    try {
      await writeFile(path, "{ nope", "utf-8");
      const result = loadFileConfig(path);
      expect(result.loaded).toBe(false);
      expect(result.config).toEqual({});
      expect(result.diagnostics[0]).toMatchObject({ code: "config_file_invalid", severity: "error" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
