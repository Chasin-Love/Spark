import { mkdtemp, mkdir, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cleanupOldTempTextAttachments } from "../src/main/tempTextAttachment.js";

describe("paste attachment retention", () => {
  it("removes only old dated folders", async () => {
    const base = await mkdtemp(join(tmpdir(), "paste-"));
    for (const d of ["2026-11-01", "2026-11-28", "2026-12-01", "keep-me"]) {
      await mkdir(join(base, d));
      await writeFile(join(base, d, "x.txt"), "x");
    }
    const removed = await cleanupOldTempTextAttachments(base, new Date(2026, 11, 1, 12));
    expect(removed).toBe(1);
    expect((await readdir(base)).sort()).toEqual(["2026-11-28", "2026-12-01", "keep-me"]);
  });
});
