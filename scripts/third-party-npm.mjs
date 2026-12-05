import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import { resolveSpawnRuntimeOptions } from "./spawn-command.mjs";

const exec = promisify(execFile);
export const hashBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
const noticeName =
  /(?:^|[._-])(?:licen[sc]es?|copying|notice|copyright|unlicense|third.party|ofl)(?:[._-]|$)/iu;

export async function readPackageNotices(directory) {
  const files = [];
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (["node_modules", ".git", "test", "tests", "fixtures"].includes(entry.name)) continue;
      // The Chromium aggregated license is distributed separately by the packaging flow via resources/licenses/electron and does not enter npm notices.
      if (entry.isFile() && entry.name === "LICENSES.chromium.html") continue;
      const full = join(path, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && noticeName.test(entry.name)) {
        const bytes = await readFile(full);
        if (bytes.includes(0) || bytes.length === 0) continue;
        files.push({ member: relative(directory, full).replaceAll("\\", "/"), bytes });
      } else if (entry.isFile() && /^readme(?:\.[^/]*)?$/iu.test(entry.name)) {
        const text = await readFile(full, "utf8");
        const match = /^(?:#{1,6}\s+licen[sc]e[^\n]*\n|licen[sc]e\s*\n[=-]+\n)/imu.exec(text);
        if (match) {
          const section = text.slice(match.index).split(/\n(?=#{1,6}\s)/u)[0];
          files.push({
            member: `${relative(directory, full).replaceAll("\\", "/")} (license section)`,
            bytes: Buffer.from(section),
          });
        }
      }
    }
  }
  await visit(directory);
  return files.sort((a, b) => a.member.localeCompare(b.member, "en"));
}

// Parse the lockfile (v9) packages section's platform constraints: the `    os/cpu/libc: [..]` lines under `  'name@version':`.
export function readLockfilePlatformConstraints(lockfileText) {
  const constraints = new Map();
  let inPackages = false;
  let key = null;
  for (const line of lockfileText.split(/\r?\n/u)) {
    if (/^\S/u.test(line)) {
      inPackages = line === "packages:";
      key = null;
      continue;
    }
    if (!inPackages) continue;
    const header = /^ {2}(?:'([^']+)'|([^\s'][^:]*)):$/u.exec(line);
    if (header) {
      key = header[1] ?? header[2];
      continue;
    }
    const field = key && /^ {4}(os|cpu|libc): \[(.*)\]$/u.exec(line);
    if (field) {
      const values = field[2]
        .split(",")
        .map((value) => value.trim().replace(/^'(.*)'$/u, "$1"))
        .filter(Boolean);
      constraints.set(key, { ...constraints.get(key), [field[1]]: values });
    }
  }
  return constraints;
}

// Mirror pnpm package-is-installable's checkList, guaranteeing consistency with actual install results (including negation semantics).
function pnpmCheckList(values, list) {
  if (list.length === 1 && list[0] === "any") return true;
  let match = false;
  let blc = 0;
  for (const value of values) {
    for (const item of list) {
      if (item[0] === "!") {
        if (item.slice(1) === value) return false;
        ++blc;
      } else {
        match = match || item === value;
      }
    }
  }
  return match || blc === list.length;
}

// targets.libc being null means the host libc is unknown (non-Linux); pnpm does not check libc in that case.
export function createInstallablePackageFilter(constraints, targets) {
  return (name, version) => {
    const wanted = constraints.get(`${name}@${version.split("(")[0]}`);
    if (!wanted) return true;
    if (wanted.os && !pnpmCheckList(targets.os, wanted.os)) return false;
    if (wanted.cpu && !pnpmCheckList(targets.cpu, wanted.cpu)) return false;
    if (wanted.libc && targets.libc && !pnpmCheckList(targets.libc, wanted.libc)) return false;
    return true;
  };
}

function hostLibc() {
  if (process.platform !== "linux") return null;
  return process.report?.getReport?.()?.header?.glibcVersionRuntime ? "glibc" : "musl";
}

// Same as pnpm checkPlatform: when supportedArchitectures is not configured only the host is taken, and `current` is replaced with the host value.
export async function readInstallTargets(root) {
  const { parse } = await import("yaml");
  const workspace = parse(await readFile(join(root, "pnpm-workspace.yaml"), "utf8")) ?? {};
  const supported = workspace.supportedArchitectures ?? {};
  const resolveCurrent = (list, current) =>
    (list ?? ["current"]).map((value) => (value === "current" ? current : value));
  const libc = hostLibc();
  return {
    os: resolveCurrent(supported.os, process.platform),
    cpu: resolveCurrent(supported.cpu, process.arch),
    libc: libc ? resolveCurrent(supported.libc, libc) : null,
  };
}

// Fix: platform packages pnpm skips per supportedArchitectures (like sharp's s390x/wasm32 builds) are never installed or distributed;
// they used to be passed through a package-name exception list that false-reported missing as soon as a new dependency arrived; now the whole subtree is skipped by lockfile platform constraints.
export function productionPackages(projects, isInstallable = () => true) {
  const own = new Set(projects.map((project) => project.name));
  const required = new Map();
  function dependencies(deps) {
    for (const [alias, info] of Object.entries(deps ?? {})) {
      const name = info.name ?? alias;
      if (!isInstallable(name, info.version)) continue;
      if (!own.has(name) && !name.startsWith("@spark/") && !info.version.startsWith("link:")) {
        required.set(`${name}@${info.version}`, { name, version: info.version });
      }
      dependencies(info.dependencies);
      dependencies(info.optionalDependencies);
    }
  }
  for (const project of projects) {
    dependencies(project.dependencies);
    dependencies(project.optionalDependencies);
  }
  return required;
}

export function assertInstalledLockfileSnapshot(rootLockfile, installedLockfile) {
  // A Windows autocrlf workspace's root lockfile may be CRLF, while a pnpm install snapshot is always written LF;
  // line-ending style does not change the dependency graph, so compare after normalization (review CR-03: raw string comparison
  // misjudged a dependency-graph-identical CRLF workspace as a stale install snapshot, and reinstalling could not remove the difference).
  const normalize = (value) => value.replaceAll("\r\n", "\n");
  if (normalize(rootLockfile) !== normalize(installedLockfile)) {
    throw new Error(
      "Installed dependency snapshot differs from pnpm-lock.yaml. Run pnpm install --frozen-lockfile.",
    );
  }
}

async function readWorkspaceProjects(root) {
  const { stdout } = await exec("pnpm", ["-r", "list", "--depth", "-1", "--json"], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
    ...resolveSpawnRuntimeOptions("pnpm"),
  });
  return JSON.parse(stdout);
}

export function createPnpmLockfileOnlyEnv(env = process.env) {
  return { ...env, NPM_CONFIG_LOCKFILE_ONLY: "true" };
}

async function readLockedWorkspaceProductionGraph(root, workspaceProjects) {
  const projects = [];
  // pnpm 10.33.2's recursive list opens the entire workspace at once on Windows, exceeding the handle limit.
  // After pinning the root lockfile, filter item by item by unique workspace name, keeping the full deduped subtree while capping peak handle count.
  for (const project of workspaceProjects) {
    const { stdout } = await exec(
      "pnpm",
      ["--filter", project.name, "list", "--prod", "--json", "--depth", "Infinity"],
      {
        cwd: root,
        env: createPnpmLockfileOnlyEnv(),
        maxBuffer: 64 * 1024 * 1024,
        ...resolveSpawnRuntimeOptions("pnpm"),
      },
    );
    const rows = JSON.parse(stdout);
    if (rows.length !== 1) {
      throw new Error(`Unexpected pnpm production graph rows for ${project.name}: ${rows.length}`);
    }
    projects.push(rows[0]);
  }
  return projects;
}

export async function readWorkspaceProductionGraph(root) {
  root = await realpath(root);
  const rootLockfile = await readFile(join(root, "pnpm-lock.yaml"), "utf8");
  let installedLockfile;
  try {
    installedLockfile = await readFile(join(root, "node_modules/.pnpm/lock.yaml"), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(
      "Installed dependency snapshot is missing. Run pnpm install --frozen-lockfile.",
      { cause: error },
    );
  }
  assertInstalledLockfileSnapshot(rootLockfile, installedLockfile);
  const workspaceProjects = await readWorkspaceProjects(root);
  const lockedProjects = await readLockedWorkspaceProductionGraph(root, workspaceProjects);
  const isInstallable = createInstallablePackageFilter(
    readLockfilePlatformConstraints(rootLockfile),
    await readInstallTargets(root),
  );
  const required = productionPackages(lockedProjects, isInstallable);
  return { required, projects: workspaceProjects };
}

export async function scanInstalledPackages(root, projects) {
  // Under pnpm's hoisted layout, ls.path can still point at a nonexistent .pnpm path; match by the real install directory and exact version.
  const installed = new Map();
  const visited = new Set();
  async function scanNodeModules(directory) {
    let actual;
    try {
      actual = await realpath(directory);
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    if (visited.has(actual)) return;
    visited.add(actual);
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(directory, entry.name);
      if (entry.name.startsWith("@")) {
        for (const scoped of await readdir(path)) await scanPackage(join(path, scoped));
      } else await scanPackage(path);
    }
  }
  async function scanPackage(directory) {
    let pkg;
    try {
      pkg = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(error.code)) return;
      throw error;
    }
    if (pkg.name && pkg.version) installed.set(`${pkg.name}@${pkg.version}`, { pkg, directory });
    await scanNodeModules(join(directory, "node_modules"));
  }
  for (const project of projects) await scanNodeModules(join(project.path, "node_modules"));
  await scanNodeModules(join(root, "node_modules"));
  await scanNodeModules(join(root, "apps/spark-cli/node_modules"));
  return installed;
}

export function missingProductionPackages(required, installed) {
  const missing = [...required].filter(([key]) => !installed.has(key)).map(([, item]) => item);
  for (const item of missing) {
    throw new Error(`Missing installed dependency: ${item.name}@${item.version}`);
  }
  return missing;
}

export async function collectNpmNotices(root, overrides) {
  root = await realpath(root);
  const { required, projects } = await readWorkspaceProductionGraph(root);
  // Fix: the identifier gate and the notice generation must scan the same install set, so nested versions don't enter only the notices while dodging the gate.
  const installed = await scanInstalledPackages(root, projects);
  const packages = [];
  const missing = [];
  const notInstalled = missingProductionPackages(required, installed);
  for (const [key, item] of [...required].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    const installedPackage = installed.get(key);
    if (!installedPackage) {
      continue;
    }
    const { pkg, directory } = installedPackage;
    const notices = await readPackageNotices(directory);
    const override = overrides.find((record) => record.package === key);
    if (override?.file) {
      const bytes = await readFile(join(root, override.file));
      if (hashBytes(bytes) !== override.sha256) throw new Error(`Changed upstream notice: ${key}`);
      notices.push({ member: override.source, bytes });
    }
    // A mere MIT-style badge in the README cannot stand in for a complete license file; such packages still need version-pinned supplementary material.
    if (
      !notices.some(({ member }) => !member.endsWith(" (license section)")) &&
      !override?.acceptedMissingNotice
    )
      missing.push(key);
    packages.push({
      ...item,
      license:
        pkg.license ??
        pkg.licenses?.map((item) => (typeof item === "string" ? item : item.type)).join(" OR ") ??
        override?.license ??
        "(not declared)",
      repository: typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url,
      ...(override?.acceptedMissingNotice
        ? { acceptedMissingNotice: override.acceptedMissingNotice }
        : {}),
      notices,
    });
  }
  if (missing.length) throw new Error(`Missing complete upstream notices:\n${missing.join("\n")}`);
  return {
    packages,
    notInstalled,
    workspaceManifests: projects.map((project) =>
      relative(root, join(project.path, "package.json")).replaceAll("\\", "/"),
    ),
  };
}
