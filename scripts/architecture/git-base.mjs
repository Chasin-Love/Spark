import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { selectDefaultBranchRef } from "./default-branch.mjs";
import { gitAddedFilesSince, gitFileNames } from "./git-file-names.mjs";
import { applyUpstreamAdmission } from "./upstream-admission.mjs";

const execFileAsync = promisify(execFile);
const ZERO_SHA = /^0{40}$/;

async function gitOut(cwd, args) {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function hasCommit(cwd, ref) {
  return (
    !!ref &&
    !ZERO_SHA.test(ref) &&
    (await gitOut(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) !== null
  );
}

function parsePrePushInput(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [localRef, localSha, remoteRef, remoteSha] = line.split(/\s+/);
      return localRef && localSha && remoteRef && remoteSha
        ? { localRef, localSha, remoteRef, remoteSha }
        : null;
    })
    .filter(Boolean);
}

/**
 * Select the comparison baseline for --changed.
 * Fix rationale: the first version used only `git diff HEAD` (working tree vs HEAD). On a clean CI checkout and at pre-push time the changes
 * are already committed, the diff is empty, and scoped violations shrink to global rules like cycle - the gate effectively did not work.
 * Architecture-check selection order: explicit > CI variables > pre-push stdin > upstream > default-branch merge-base > HEAD.
 */
export async function resolveDiffBase(
  cwd = process.cwd(),
  { explicit = null, env = process.env } = {},
) {
  const pick = async (ref, label, mergeBase = false) => {
    if (!(await hasCommit(cwd, ref))) return null;
    if (!mergeBase) return { base: ref, label };
    const base = await gitOut(cwd, ["merge-base", "HEAD", ref]);
    return base ? { base, label: `merge-base ${label}` } : null;
  };
  const explicitRef =
    explicit ??
    env.SPARK_PRE_PUSH_BASE?.trim() ??
    env.SPARK_AFFECTED_TEST_BASE?.trim() ??
    env.ARCHITECTURE_BASE?.trim();
  if (explicitRef) {
    const chosen = await pick(explicitRef, `explicit ${explicitRef}`, true);
    if (!chosen) throw new Error(`Explicit base does not exist or is not a commit: ${explicitRef}`);
    return chosen;
  }
  for (const key of [
    "CI_MERGE_REQUEST_DIFF_BASE_SHA",
    "CI_MERGE_REQUEST_TARGET_BRANCH_SHA",
    "CI_COMMIT_BEFORE_SHA",
  ]) {
    const chosen = await pick(env[key], `${key} ${env[key]}`);
    if (chosen) return chosen;
  }
  const entries = parsePrePushInput(env.SPARK_PRE_PUSH_STDIN ?? "");
  if (entries.length > 0) {
    const head = await gitOut(cwd, ["rev-parse", "HEAD"]);
    const candidate =
      entries.find((entry) => entry.localSha === head && !ZERO_SHA.test(entry.localSha)) ??
      entries.find((entry) => !ZERO_SHA.test(entry.localSha));
    const chosen =
      candidate && (await pick(candidate.remoteSha, `pre-push remote ${candidate.remoteRef}`));
    if (chosen) return chosen;
  }
  const upstream = await gitOut(cwd, [
    "rev-parse",
    "--abbrev-ref",
    "--symbolic-full-name",
    "@{upstream}",
  ]);
  const viaUpstream = upstream && (await pick(upstream, `upstream ${upstream}`, true));
  if (viaUpstream) return viaUpstream;
  // The architecture check prefers origin/staging, then origin/HEAD;
  // otherwise a long-lived branch miscounts historical differences not yet merged from staging into main as new changes on this branch.
  const originHead =
    (await gitOut(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"])) ?? null;
  const existing = new Set();
  for (const ref of [
    "origin/staging",
    originHead,
    "origin/main",
    "origin/master",
    "main",
    "master",
  ]) {
    if (ref && (await hasCommit(cwd, ref))) existing.add(ref);
  }
  const ref = selectDefaultBranchRef({
    originHead,
    hasCommit: (candidate) => existing.has(candidate),
  });
  const viaDefault = ref && (await pick(ref, ref, true));
  if (viaDefault) return viaDefault;
  return { base: "HEAD", label: "HEAD (working-tree diff only; no remote baseline found)" };
}

export async function changedFilesFromGit(cwd = process.cwd(), { base = "HEAD" } = {}) {
  const [diff, untracked] = await Promise.all([
    gitFileNames(cwd, ["diff", "--name-only", "-z", base]),
    gitFileNames(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return [...new Set([...diff, ...untracked])];
}

/**
 * Files added relative to base (including untracked). When since is passed, only tracked files whose first entry into history is later than since are kept;
 * untracked files always count as new. An empty since disables filtering.
 */
export async function addedFilesFromGit(
  cwd = process.cwd(),
  {
    base = "HEAD",
    since = null,
    acceptedUpstreamCommits = [],
    acceptedUpstreamSnapshot = null,
  } = {},
) {
  const [added, untracked] = await Promise.all([
    gitFileNames(cwd, ["diff", "--name-only", "-z", "--diff-filter=A", base]),
    gitFileNames(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  const untrackedSet = new Set(untracked);
  let enforced = added;
  let recent = null;
  if (since) {
    recent = new Set(await gitAddedFilesSince(cwd, { since }));
    enforced = added.filter((file) => untrackedSet.has(file) || recent.has(file));
  }
  return applyUpstreamAdmission(cwd, {
    base,
    candidates: [...new Set([...enforced, ...untracked])],
    untracked,
    admissions: acceptedUpstreamCommits,
    snapshotPath: acceptedUpstreamSnapshot,
    eligibleHistoryFiles: recent,
  });
}
