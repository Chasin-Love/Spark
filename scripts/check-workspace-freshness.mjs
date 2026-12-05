#!/usr/bin/env node
// Baseline freshness check before starting work - if the current branch is behind its own remote, or (for non-feature branches) behind
// origin/main beyond the threshold, fail immediately, preventing analysis, test-writing and fixing already-gone problems on an old architecture.
//
// Background: the local zcode-cua once lagged origin/main by 140 commits (local Skill still
// 558 lines while mainline had converged to 128), and the z-code integration branch once lagged its own remote by 29 commits; both saw work started on
// a stale baseline. Run this script before any session begins (the zcode-cua repository uses its python equivalent).
//
// Decision rules:
//   1) Behind its own remote tracking branch (by any amount) -> fail: git merge --ff-only <upstream> first.
//   2) ahead==0 and behind origin/main beyond the threshold -> fail: a local main-like branch is purely stale.
//   3) ahead>0 (feature/MR branch) and behind origin/main beyond the threshold -> warn, don't fail: divergence is normal,
//      but the numbers are printed and rebasing is your call (don't rebase blindly with unmerged draft changes).
//
// Usage: node scripts/check-workspace-freshness.mjs [--max-behind-main 50] [--no-fetch]

import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const args = process.argv.slice(2);
const maxBehindMainIndex = args.indexOf("--max-behind-main");
const maxBehindMain =
  maxBehindMainIndex >= 0 ? Number(args[maxBehindMainIndex + 1]) : 50;
if (!Number.isInteger(maxBehindMain) || maxBehindMain < 0) {
  console.error("[freshness] --max-behind-main requires a non-negative integer");
  process.exit(2);
}
const doFetch = !args.includes("--no-fetch");

async function git(...gitArgs) {
  const { stdout } = await execFile("git", gitArgs, { encoding: "utf8" });
  return stdout.trim();
}

if (doFetch) {
  await git("fetch", "origin", "--prune");
}

const branch = await git("rev-parse", "--abbrev-ref", "HEAD");
let upstream = null;
try {
  upstream = await git("rev-parse", "--abbrev-ref", "@{upstream}");
} catch {
  console.warn(
    `[freshness] ${branch} has no remote tracking branch; skipping the behind-remote check (forgot push -u?)`,
  );
}

const failures = [];
if (upstream) {
  const behindRemote = Number(await git("rev-list", "--count", `HEAD..${upstream}`));
  if (behindRemote > 0) {
    failures.push(
      `${branch} is ${behindRemote} commits behind ${upstream}: run git merge --ff-only ${upstream} first`,
    );
  }
}

let mainReport = "";
try {
  await git("rev-parse", "--verify", "origin/main^{commit}");
  const aheadMain = Number(
    await git("rev-list", "--count", `origin/main..HEAD`),
  );
  const behindMain = Number(
    await git("rev-list", "--count", `HEAD..origin/main`),
  );
  mainReport = `vs origin/main: ahead ${aheadMain} / behind ${behindMain} (threshold ${maxBehindMain})`;
  if (behindMain > maxBehindMain) {
    const message = `${behindMain} commits behind origin/main, over the threshold ${maxBehindMain}`;
    if (aheadMain === 0) {
      failures.push(`${message}: git merge --ff-only origin/main or rebuild the branch`);
    } else {
      console.warn(
        `[freshness] warning: ${message}. This is a feature/MR branch (ahead ${aheadMain}),` +
          `divergence itself is normal; to align with mainline, confirm the MR status first (do not blindly rebase a frozen Draft MR).`,
      );
    }
  }
} catch {
  console.warn("[freshness] The repository has no origin/main; skipping the main distance check.");
}

if (failures.length > 0) {
  console.error(`[freshness] Baseline is stale; refusing to start work on an old architecture (current branch: ${branch}):`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `[freshness] Baseline fresh: ${branch}${upstream ? ` (in sync with ${upstream})` : ""}${
    mainReport ? `, ${mainReport}` : ""
  }`,
);
