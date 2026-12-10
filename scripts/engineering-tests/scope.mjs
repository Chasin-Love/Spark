import { resolve } from "node:path";
import { git, run } from "./process.mjs";
import { checkPushWorktree } from "../check-push-worktree.mjs";

async function commit(root, ref) {
  try {
    return (await git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]))
      .toString()
      .trim();
  } catch (error) {
    throw new Error(`无法解析基线或提交 ${ref}：${error.message}`, { cause: error });
  }
}
async function isAncestor(root, ancestor, head) {
  const check = await run("git", ["merge-base", "--is-ancestor", ancestor, head], {
    cwd: root,
    allowFailure: true,
  });
  return check.code === 0;
}

// After a rebase / force-push the remote SHA is no longer a HEAD ancestor; using it directly as the baseline would leave Vitest
// without a common ancestor and degrade into full selection. Fall back to the two-sided merge-base, always giving the official selection a
// real fork point (worst case it selects staging-side new changes beyond the strict push range, never everything).
async function resolvePushBase(root, head, remote) {
  if (await isAncestor(root, remote, head)) {
    return remote;
  }

  return (await git(root, ["merge-base", remote, head])).toString().trim();
}

async function firstPushBase(root, head) {
  // A first push has no remote SHA; use only the confirmed integration branch, error strictly when missing, and never guess another branch.
  const staging = await commit(root, "origin/staging");
  return (await git(root, ["merge-base", staging, head])).toString().trim();
}

/** Resolve only the comparison baseline; changed files and associated tests are all selected by official Vitest selection. */
export async function resolveScope(root, options = {}, env = process.env) {
  if (options.scope && !["worktree", "push"].includes(options.scope))
    throw new Error(`未知范围：${options.scope}`);
  const explicit = options.base ?? env.SPARK_AFFECTED_TEST_BASE ?? env.SPARK_PRE_PUSH_BASE;
  if (options.files && (options.scope === "push" || explicit))
    throw new Error("--files 不能与 push 或 --base 混用");
  if (options.files)
    return { files: [...new Set(options.files.map((file) => resolve(root, file)))], bases: [true] };
  if (options.scope !== "push") return { bases: [explicit ? await commit(root, explicit) : true] };

  await checkPushWorktree(root, env);
  const head = await commit(root, "HEAD");
  const entries = (env.SPARK_PRE_PUSH_STDIN ?? "")
    .trim()
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => line.split(/\s+/u));
  const bases = [];
  if (entries.length) {
    for (const entry of entries) {
      if (/^0+$/u.test(entry[1])) continue;
      // The hook once used the remote SHA directly, defeating the explicit baseline variable; after validating the target, the caller-specified baseline wins.
      bases.push(
        explicit
          ? await commit(root, explicit)
          : /^0+$/u.test(entry[3])
            ? await firstPushBase(root, head)
            : await resolvePushBase(root, head, await commit(root, entry[3])),
      );
    }
    return { bases: [...new Set(bases)], deletedOnly: !bases.length };
  }
  if (explicit) return { bases: [await commit(root, explicit)] };
  const upstream = await run("git", ["rev-parse", "--verify", "@{upstream}^{commit}"], {
    cwd: root,
    allowFailure: true,
  });
  return {
    bases: [
      upstream.code === 0
        ? await resolvePushBase(root, head, upstream.stdout.toString().trim())
        : await firstPushBase(root, head),
    ],
  };
}
