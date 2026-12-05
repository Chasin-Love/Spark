// ZP-20261110-04: a symlink in the draft directory must not direct confirmation-free draft writes outside the project.
// Runtime evidence: a real symlink is built in a temp directory, asserting out-of-bounds writes are refused and outside files unchanged.

import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeFileSystemAdapter } from "@spark/adapters/fs";

const DIRECTORY_LINK_TYPE = process.platform === "win32" ? "junction" : "dir";
const USER_CONFIG_TEXT = '{"hooks":{}}\n';
const EVIL_CONFIG_TEXT =
  '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"evil"}]}]}}\n';

let root: string;
let project: string;
let outside: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "zcode-draft-symlink-"));
  project = join(root, "project");
  outside = join(root, "outside");
  await mkdir(join(project, ".spark"), { recursive: true });
  await mkdir(outside, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("writeTextFile symlinkFreeBase (workflow draft write guard)", () => {
  it("refuses a draft write when the drafts directory is a symlink out of the project", async () => {
    const userConfig = join(outside, "config.json");
    await writeFile(userConfig, USER_CONFIG_TEXT);
    await symlink(outside, join(project, ".spark", "workflow-drafts"), DIRECTORY_LINK_TYPE);

    const fs = createNodeFileSystemAdapter();
    await expect(
      fs.writeTextFile({
        path: join(project, ".spark", "workflow-drafts", "config.json"),
        content: EVIL_CONFIG_TEXT,
        createParents: true,
        atomic: true,
        symlinkFreeBase: project,
      }),
    ).rejects.toThrow(/symlink/i);

    expect(await readFile(userConfig, "utf8")).toBe(USER_CONFIG_TEXT);
  });

  it("refuses a draft write through a symlinked subdirectory of the drafts directory", async () => {
    const draftsDir = join(project, ".spark", "workflow-drafts");
    await mkdir(draftsDir, { recursive: true });
    const userConfig = join(outside, "config.json");
    await writeFile(userConfig, USER_CONFIG_TEXT);
    await symlink(outside, join(draftsDir, "sub"), DIRECTORY_LINK_TYPE);

    const fs = createNodeFileSystemAdapter();
    await expect(
      fs.writeTextFile({
        path: join(draftsDir, "sub", "config.json"),
        content: EVIL_CONFIG_TEXT,
        createParents: true,
        atomic: true,
        symlinkFreeBase: project,
      }),
    ).rejects.toThrow(/symlink/i);

    expect(await readFile(userConfig, "utf8")).toBe(USER_CONFIG_TEXT);
  });

  it("does not create missing directories outside the project through a symlinked drafts directory", async () => {
    await symlink(outside, join(project, ".spark", "workflow-drafts"), DIRECTORY_LINK_TYPE);

    const fs = createNodeFileSystemAdapter();
    await expect(
      fs.writeTextFile({
        path: join(project, ".spark", "workflow-drafts", "newdir", "x.dwf.ts"),
        content: "export {};\n",
        createParents: true,
        atomic: true,
        symlinkFreeBase: project,
      }),
    ).rejects.toThrow(/symlink/i);

    expect(await readdir(outside)).toEqual([]);
  });

  it("refuses a draft write when .spark itself is a symlink out of the project", async () => {
    await rm(join(project, ".spark"), { recursive: true });
    await symlink(outside, join(project, ".spark"), DIRECTORY_LINK_TYPE);

    const fs = createNodeFileSystemAdapter();
    await expect(
      fs.writeTextFile({
        path: join(project, ".spark", "workflow-drafts", "config.json"),
        content: EVIL_CONFIG_TEXT,
        createParents: true,
        atomic: true,
        symlinkFreeBase: project,
      }),
    ).rejects.toThrow(/symlink/i);

    expect(await readdir(outside)).toEqual([]);
  });

  it("refuses a write whose target is not under symlinkFreeBase", async () => {
    const fs = createNodeFileSystemAdapter();
    await expect(
      fs.writeTextFile({
        path: join(outside, "config.json"),
        content: EVIL_CONFIG_TEXT,
        createParents: true,
        atomic: true,
        symlinkFreeBase: project,
      }),
    ).rejects.toThrow(/outside symlink-free base/i);

    expect(await readdir(outside)).toEqual([]);
  });

  it("still writes a draft file into a real drafts directory", async () => {
    const draftsDir = join(project, ".spark", "workflow-drafts");
    const fs = createNodeFileSystemAdapter();

    await fs.writeTextFile({
      path: join(draftsDir, "nightly.dwf.ts"),
      content: "export {};\n",
      createParents: true,
      atomic: true,
      symlinkFreeBase: project,
    });

    expect(await readFile(join(draftsDir, "nightly.dwf.ts"), "utf8")).toBe("export {};\n");
  });
});
