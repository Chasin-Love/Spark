import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, lstat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { movePluginDataToTrash } from "../src/plugins/plugin-data-trash.js";

// Spark item 28. Invented plugin files are TEST DATA.
const src = readFileSync(new URL("../src/plugins/marketplace.ts", import.meta.url), "utf8");

describe("plugin uninstall keeps the data folder in trash", () => {
  it("marketplace uninstall no longer rm's the plugin data dir", () => {
    expect(src).not.toMatch(/rm\(getPluginDataDir\(/);
    expect(src).toMatch(/movePluginDataToTrash\(getPluginDataDir\(/);
  });
  it("moves data to trash with contents intact", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-pd-"));
    const data = join(d, "data", "p@m");
    await mkdir(join(data, "sub"), { recursive: true });
    await writeFile(join(data, "notes.txt"), "TEST DATA made by plugin");
    await writeFile(join(data, "sub", "b.bin"), Buffer.from([0, 1, 2, 255]));
    const dest = await movePluginDataToTrash(data, "p@m", { trashRoot: join(d, "trash") });
    await expect(lstat(data)).rejects.toThrow();
    expect(await readFile(join(dest, "notes.txt"), "utf8")).toBe("TEST DATA made by plugin");
    expect([...(await readFile(join(dest, "sub", "b.bin")))]).toEqual([0, 1, 2, 255]);
    await rm(d, { recursive: true });
  });
  it("same plugin twice never overwrites", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-pd-"));
    const now = new Date("2026-01-01T00:00:00Z");
    for (const body of ["one", "two"]) {
      const data = join(d, "x");
      await mkdir(data);
      await writeFile(join(data, "f"), body);
      await movePluginDataToTrash(data, "p@m", { trashRoot: join(d, "trash"), now });
    }
    expect((await readdir(join(d, "trash"))).length).toBe(2);
    await rm(d, { recursive: true });
  });
  it("copy failure keeps the original", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-pd-"));
    const data = join(d, "x");
    await mkdir(data);
    await writeFile(join(data, "f"), "keep");
    await writeFile(join(d, "trash"), "a file, not a folder");
    await expect(movePluginDataToTrash(data, "p", { trashRoot: join(d, "trash") })).rejects.toThrow();
    expect(await readFile(join(data, "f"), "utf8")).toBe("keep");
    await rm(d, { recursive: true });
  });
  it("no data dir = nothing to do", async () => {
    expect(await movePluginDataToTrash("/nonexistent/spark-x", "p")).toBe("");
  });
});
