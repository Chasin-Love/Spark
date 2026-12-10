import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isGitContextSharingEnabled,
  resolveGitSnapshot,
  setGitContextSharingEnabled,
} from "../src/context/git-snapshot.js";

// Spark item 26: "Share git status with the model" switch, ON by default.
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "spark-git-ctx-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test User", "-c", "user.email=t@example.com", ...args], { cwd: dir, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "secret-name.txt"), "x");
  git("add", ".");
  git("commit", "-q", "-m", "private commit subject");
  writeFileSync(join(dir, "changed-file-name.txt"), "y");
  return dir;
}

describe("git context sharing switch", () => {
  afterEach(() => setGitContextSharingEnabled(true));

  it("is ON by default (original behaviour)", () => {
    expect(isGitContextSharingEnabled()).toBe(true);
  });

  it("ON: branch, changed file names and commit subjects are collected", async () => {
    const dir = makeRepo();
    const snap = await resolveGitSnapshot(dir);
    expect(snap.isGitRepository).toBe(true);
    expect(snap.gitBranch).toBe("main");
    expect(JSON.stringify(snap.gitStatusLines)).toContain("changed-file-name.txt");
    expect(JSON.stringify(snap.recentCommits)).toContain("private commit subject");
  });

  it("OFF: nothing about the repo is returned", async () => {
    const dir = makeRepo();
    setGitContextSharingEnabled(false);
    const snap = await resolveGitSnapshot(dir);
    expect(snap).toEqual({ isGitRepository: false, gitStatus: "not_repo" });
    const text = JSON.stringify(snap);
    for (const secret of ["main", "changed-file-name", "private commit subject", "Test User"])
      expect(text).not.toContain(secret);
  });

  it("flipping back ON restores it", async () => {
    const dir = makeRepo();
    setGitContextSharingEnabled(false);
    setGitContextSharingEnabled(true);
    expect((await resolveGitSnapshot(dir)).gitBranch).toBe("main");
  });
});
