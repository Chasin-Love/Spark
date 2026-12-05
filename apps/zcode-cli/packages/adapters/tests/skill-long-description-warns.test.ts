import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NodeSkillAdapter } from "../src/skills/index.js";

describe("a skill with a very long description is kept with a warning (never dropped)", () => {
  it("keeps the skill, shortens the description to 1024 chars, reports a warning", async () => {
    const home = await mkdtemp(join(tmpdir(), "spark-skill-"));
    const dir = join(home, ".spark", "skills", "long-one");
    await mkdir(dir, { recursive: true });
    const long = "word ".repeat(600);
    await writeFile(join(dir, "SKILL.md"), `---\nname: long-one\ndescription: ${long}\n---\nBody text\n`);
    const adapter = new NodeSkillAdapter({ homeDirectory: home });
    const out = await adapter.discoverSkills({ workingDirectory: home });
    const skill = out.skills.find((item) => item.name === "long-one");
    expect(skill).toBeTruthy();
    expect(skill!.description.length).toBe(1024);
    const diag = out.diagnostics.find((item) => item.code === "skill_description_too_long");
    expect(diag?.severity).toBe("warning");
  });
});
