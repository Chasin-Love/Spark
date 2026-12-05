import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, symlink, lstat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { moveSkillToTrash } from "../src/skills/skillTrash.js";

// Spark item 27. Invented skill files are TEST DATA.
const src = readFileSync(new URL("../src/skills/skillsService.ts", import.meta.url), "utf8");

describe("skill delete goes to trash", () => {
  it("both delete paths in skillsService no longer rm the skill folder", () => {
    expect(src).not.toMatch(/await rm\(dirname\(skill\.path\)/);
    expect(src).not.toMatch(/await rm\(join\(canonicalParent, skillLeafName\)/);
    expect((src.match(/moveSkillToTrash\(/g) ?? []).length).toBe(2);
  });
  it("moves a skill folder to trash with contents intact", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-sk-"));
    const skill = join(d, "skills", "my-skill");
    await mkdir(join(skill, "sub"), { recursive: true });
    await writeFile(join(skill, "SKILL.md"), "TEST DATA skill body");
    await writeFile(join(skill, "sub", "a.txt"), "second");
    const trash = join(d, "trash");
    const dest = await moveSkillToTrash(skill, { trashRoot: trash });
    await expect(lstat(skill)).rejects.toThrow();
    expect(await readFile(join(dest, "SKILL.md"), "utf8")).toBe("TEST DATA skill body");
    expect(await readFile(join(dest, "sub", "a.txt"), "utf8")).toBe("second");
    await rm(d, { recursive: true });
  });
  it("same name twice never overwrites", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-sk-"));
    const trash = join(d, "trash");
    const now = new Date("2026-01-01T00:00:00Z");
    for (const body of ["one", "two"]) {
      const s = join(d, "x");
      await mkdir(s);
      await writeFile(join(s, "SKILL.md"), body);
      await moveSkillToTrash(s, { trashRoot: trash, now });
    }
    expect((await readdir(trash)).length).toBe(2);
    await rm(d, { recursive: true });
  });
  it("a symlinked skill: the link goes to trash, the target stays untouched", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-sk-"));
    const target = join(d, "real");
    await mkdir(target);
    await writeFile(join(target, "SKILL.md"), "keep me");
    const link = join(d, "link");
    await symlink(target, link);
    await moveSkillToTrash(link, { trashRoot: join(d, "trash") });
    await expect(lstat(link)).rejects.toThrow();
    expect(await readFile(join(target, "SKILL.md"), "utf8")).toBe("keep me");
    await rm(d, { recursive: true });
  });
  it("if the copy fails the original stays", async () => {
    const d = await mkdtemp(join(tmpdir(), "spark-sk-"));
    const s = join(d, "s");
    await mkdir(s);
    await writeFile(join(s, "SKILL.md"), "x");
    await writeFile(join(d, "trash"), "a file, not a folder");
    await expect(moveSkillToTrash(s, { trashRoot: join(d, "trash") })).rejects.toThrow();
    expect(await readFile(join(s, "SKILL.md"), "utf8")).toBe("x");
    await rm(d, { recursive: true });
  });
});
