import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSubagentsService } from "../src/subagents/subagentsService.js";

describe("deleteAgent containment (A14)", () => {
  it("refuses a path whose folder is a symlink to somewhere else, and a plain outside path", async () => {
    const base = await mkdtemp(join(tmpdir(), "agentdel-"));
    const outside = join(base, "outside");
    await mkdir(join(outside, "agents"), { recursive: true });
    const victim = join(outside, "agents", "victim.md");
    await writeFile(victim, "x");
    const ws = join(base, "ws");
    await mkdir(ws, { recursive: true });
    await symlink(outside, join(ws, ".spark"));
    const service = createSubagentsService({ baseDir: join(base, "data") } as never);
    await expect(
      service.deleteAgent({ filePath: join(ws, ".spark", "agents", "victim.md"), agentId: "a" } as never),
    ).rejects.toThrow(/outside the agents folders/);
    await expect(
      service.deleteAgent({ filePath: join(base, "elsewhere", "victim.md"), agentId: "a" } as never),
    ).rejects.toThrow(/outside the agents folders/);
    expect(existsSync(victim)).toBe(true);
  });
});
