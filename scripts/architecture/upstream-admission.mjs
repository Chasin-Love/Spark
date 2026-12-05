import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gitFileNames } from "./git-file-names.mjs";
import { readUpstreamSnapshot } from "./upstream-snapshot.mjs";

const exec = promisify(execFile);

async function requireMergedCommit(cwd, commit) {
  try {
    await exec("git", ["merge-base", "--is-ancestor", commit, "HEAD"], { cwd });
  } catch (cause) {
    // A --no-commit merge is not yet a HEAD ancestor; only the parent commit Git is currently merging is accepted, avoiding a commit-first-to-check requirement.
    let mergeHeads = [];
    try {
      const { stdout } = await exec("git", ["rev-parse", "--git-path", "MERGE_HEAD"], { cwd });
      mergeHeads = (await readFile(resolve(cwd, stdout.trim()), "utf8")).trim().split(/\s+/);
    } catch {
      // With no merge in progress, keep rejecting per the HEAD-ancestor constraint.
    }
    for (const mergeHead of mergeHeads) {
      try {
        await exec("git", ["merge-base", "--is-ancestor", commit, mergeHead], { cwd });
        return;
      } catch {
        // Multi-parent merges are checked parent by parent; no arbitrary local commit counts as merged.
      }
    }
    throw new Error(`The upstream admission commit must exist and be merged into HEAD or the current MERGE_HEAD: ${commit}`, {
      cause,
    });
  }
}

const diffOptions = ["--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z"];

/** lint's existing-line count is judged only from the two current Git snapshots, never turning one admission into a permanent path exemption. */
export async function pristineUpstreamFiles(cwd, admissions, snapshotPath = null) {
  if (snapshotPath) return (await readUpstreamSnapshot(cwd, snapshotPath)).accepted;
  const accepted = new Set();
  const tracked = new Set(await gitFileNames(cwd, ["ls-files", "-z"]));
  for (const { commit, previousHead } of admissions) {
    await Promise.all([requireMergedCommit(cwd, commit), requireMergedCommit(cwd, previousHead)]);
    const [files, workingDifference, stagedDifference] = await Promise.all([
      gitFileNames(cwd, ["ls-tree", "-r", "--name-only", "-z", commit, "--"]),
      gitFileNames(cwd, ["diff", ...diffOptions, commit, "--"]),
      gitFileNames(cwd, ["diff", "--cached", ...diffOptions, commit, "--"]),
    ]);
    const different = new Set([...workingDifference, ...stagedDifference]);
    for (const file of files) {
      if (tracked.has(file) && !different.has(file)) accepted.add(file);
    }
  }
  return accepted;
}

/**
 * A pinned upstream only accepts files introduced verbatim and does not change the actual push comparison scope.
 * Compare both the staging area and the working tree: comparing only the working tree would misjudge a "stage a change then restore the file" commit as upstream-verbatim.
 */
export async function applyUpstreamAdmission(
  cwd,
  { base, candidates, untracked, admissions, eligibleHistoryFiles, snapshotPath = null },
) {
  if (admissions.length === 0 && !snapshotPath) return candidates;
  const required = new Set(candidates);
  const introducedFiles = new Set();
  const accepted = new Set();
  const untrackedSet = new Set(untracked);
  let historical = new Set();
  const [workingChanges, stagedChanges, tracked] = await Promise.all([
    gitFileNames(cwd, ["diff", ...diffOptions, "--diff-filter=ACMRT", base, "--"]),
    gitFileNames(cwd, ["diff", "--cached", ...diffOptions, "--diff-filter=ACMRT", base, "--"]),
    gitFileNames(cwd, ["ls-files", "-z"]),
  ]);
  const changed = new Set([...workingChanges, ...stagedChanges]);
  const trackedSet = new Set(tracked);
  if (snapshotPath) {
    const snapshot = await readUpstreamSnapshot(cwd, snapshotPath);
    historical = snapshot.historical;
    for (const file of snapshot.introduced) {
      if (eligibleHistoryFiles && !eligibleHistoryFiles.has(file)) continue;
      if (!trackedSet.has(file) || untrackedSet.has(file)) continue;
      introducedFiles.add(file);
      if (changed.has(file)) required.add(file);
    }
    for (const file of snapshot.accepted) accepted.add(file);
  }
  for (const { commit, previousHead } of admissions) {
    await Promise.all([requireMergedCommit(cwd, commit), requireMergedCommit(cwd, previousHead)]);
    const [introduced, files, workingDifference, stagedDifference] = await Promise.all([
      gitFileNames(cwd, ["diff", ...diffOptions, "--diff-filter=A", previousHead, commit, "--"]),
      gitFileNames(cwd, ["ls-tree", "-r", "--name-only", "-z", commit, "--"]),
      gitFileNames(cwd, ["diff", ...diffOptions, commit, "--"]),
      gitFileNames(cwd, ["diff", "--cached", ...diffOptions, commit, "--"]),
    ]);
    const different = new Set([...workingDifference, ...stagedDifference]);
    for (const file of introduced) {
      if (eligibleHistoryFiles && !eligibleHistoryFiles.has(file)) continue;
      if (!trackedSet.has(file) || untrackedSet.has(file)) continue;
      introducedFiles.add(file);
      // After the first push the path is no longer new; later edits still must exit existing-stock admission and register the module.
      if (changed.has(file)) required.add(file);
    }
    // A later upstream may verbatim-update previously introduced paths; still open only to new paths in the admission history, never expanded to ordinary old files.
    for (const file of files) if (!different.has(file)) accepted.add(file);
  }
  return [...required].filter(
    (file) => !historical.has(file) && (!introducedFiles.has(file) || !accepted.has(file)),
  );
}
