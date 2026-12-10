import { access, chmod, cp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ServerTarget } from "../runtime/manifest.js";

const NODE_BUILTIN_MODULES = new Set(builtinModules);

/** extracts the bundle's top-level bare module references, filtering Node builtins. */
export function collectBareModuleSpecifiers(source: string): Set<string> {
  const names = new Set<string>();
  const specifierPattern =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"'\n]+)["']/g;
  let match: RegExpExecArray | null;
  while ((match = specifierPattern.exec(source)) !== null) {
    const specifier = match[1];
    if (!specifier || specifier.startsWith(".") || specifier.startsWith("/")) continue;
    if (specifier.startsWith("node:")) continue;
    const segments = specifier.split("/");
    const packageName = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
    if (!packageName || NODE_BUILTIN_MODULES.has(packageName)) continue;
    names.add(packageName);
  }
  return names;
}

async function readPackageJson(packageDir: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(join(packageDir, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

async function findDependencyDir(fromDir: string, name: string): Promise<string | null> {
  let current = resolve(fromDir);
  while (true) {
    const candidate = join(current, "node_modules", ...name.split("/"));
    if ((await readPackageJson(candidate)) !== null) return await realpath(candidate);
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** recursively resolves the production + optional dependency closure from the entry package set. */
export async function resolveProductionPackageClosure(
  entryPackageNames: readonly string[],
  nodeModulesDir: string,
  workspacePackageDirs: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, string>> {
  const closure = new Map<string, string>();
  const queue: Array<{ name: string; fromDir: string; optional: boolean }> = entryPackageNames.map(
    (name) => ({
      name,
      fromDir: dirname(resolve(nodeModulesDir)),
      optional: true,
    }),
  );

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const packageDir =
      (await findDependencyDir(item.fromDir, item.name)) ??
      workspacePackageDirs.get(item.name) ??
      null;
    if (!packageDir) {
      if (item.optional) continue;
      throw new Error(
        `Missing production dependency in workspace: ${item.name} (from ${item.fromDir})`,
      );
    }
    const existing = closure.get(item.name);
    if (existing) {
      // pnpm peer dependencies may legitimately resolve to multiple versions. The release root keeps the first version, and nested node_modules
      // of packages with known peer conflicts are kept at copy time.
      continue;
    }
    closure.set(item.name, packageDir);

    const packageJson = await readPackageJson(packageDir);
    const dependencies = (packageJson?.dependencies ?? {}) as Record<string, string>;
    const optionalDependencies = (packageJson?.optionalDependencies ?? {}) as Record<
      string,
      string
    >;
    for (const dependencyName of Object.keys(dependencies)) {
      queue.push({
        name: dependencyName,
        fromDir: packageDir,
        optional: dependencyName in optionalDependencies,
      });
    }
    for (const dependencyName of Object.keys(optionalDependencies)) {
      queue.push({ name: dependencyName, fromDir: packageDir, optional: true });
    }
  }
  return closure;
}

/** node-pty keeps only runtime files and the target platform prebuild, rejecting host build artifacts. */
export function isNodePtyRuntimePath(relativePath: string, target: ServerTarget): boolean {
  const normalized = relativePath.split(sep).join("/");
  if (normalized === "" || normalized === "package.json") return true;
  // the runtime-file allowlist once missed in-package licenses; after module splitting, the notices a release package needs must still be kept.
  if (/^(?:LICENSE|NOTICE|COPYING)(?:[._-].*)?$/iu.test(normalized)) return true;
  if (normalized === "lib" || normalized.startsWith("lib/")) return true;
  if (normalized === "typings" || normalized.startsWith("typings/")) return true;
  return (
    normalized === "prebuilds" ||
    normalized === `prebuilds/${target}` ||
    normalized.startsWith(`prebuilds/${target}/`)
  );
}

export function isTargetSpecificPackage(packageName: string, target: ServerTarget): boolean {
  if (packageName.startsWith("@napi-rs/keyring-")) {
    const suffix = target.startsWith("linux-")
      ? "-gnu"
      : target.startsWith("win32-")
        ? "-msvc"
        : "";
    return packageName === `@napi-rs/keyring-${target}${suffix}`;
  }
  if (!packageName.startsWith("@mbears/opentui-core-")) return true;
  return packageName === `@mbears/opentui-core-${target}`;
}

export async function copyPackageDir(
  sourceDir: string,
  targetDir: string,
  filter?: (relativePath: string) => boolean,
  includeNestedNodeModules = false,
): Promise<void> {
  await cp(sourceDir, targetDir, {
    recursive: true,
    dereference: true,
    filter: (source) => {
      const relativePath = relative(sourceDir, source);
      if (relativePath === "") return true;
      if (
        !includeNestedNodeModules &&
        (relativePath === "node_modules" || relativePath.split(sep).includes("node_modules"))
      ) {
        return false;
      }
      return filter ? filter(relativePath) : true;
    },
  });
}

export async function pruneKoffiRuntime(
  sourceDir: string,
  targetDir: string,
  target: ServerTarget,
): Promise<void> {
  const [platform, architecture] = target.split("-");
  const targetKeys =
    platform === "linux"
      ? [`linux_${architecture}`, `musl_${architecture}`]
      : [`${platform}_${architecture}`];
  const sourceBuild = join(sourceDir, "build", "koffi");
  const targetBuild = join(targetDir, "build", "koffi");
  await rm(targetBuild, { recursive: true, force: true });
  await mkdir(targetBuild, { recursive: true });
  for (const targetKey of targetKeys) {
    const sourcePath = join(sourceBuild, targetKey);
    try {
      await access(sourcePath);
    } catch {
      continue;
    }
    await cp(sourcePath, join(targetBuild, targetKey), {
      recursive: true,
      dereference: true,
    });
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** build guard: the node-pty JS and native in a release package must come from the same version. */
export function assertNodePtyNativeMatchesJs(input: {
  target: ServerTarget;
  jsVersion: unknown;
  nativeSource: string;
  nativeVersion: unknown;
}): void {
  if (typeof input.jsVersion === "string" && input.jsVersion === input.nativeVersion) return;
  throw new Error(
    `node-pty JS ${String(input.jsVersion)} does not match native ${input.nativeSource} ` +
      `${String(input.nativeVersion)} for ${input.target}; JS and pty.node must come from the same package version`,
  );
}

export async function ensureNodePtyPrebuild(
  options: { target: ServerTarget; workspaceNodeModulesDir: string },
  nodeModulesTargetDir: string,
): Promise<void> {
  const stagedDir = join(nodeModulesTargetDir, "node-pty");
  const prebuildDir = join(stagedDir, "prebuilds", options.target);
  let nativeSource = "node-pty";
  let nativeVersion = (await readPackageJson(stagedDir))?.version;
  // Bug cause: desktop Linux packaging's beforePack backfills the platform package's pty.node into the shared workspace node-pty,
  // and a later staging of the same checkout copies that file; the old logic skipped the whole-package replacement when pty.node already existed,
  // and since nativeVersion came from the same official package.json, the guard below could not spot the mix. linux therefore ignores file existence.
  if (options.target.startsWith("linux-") || !(await pathExists(join(prebuildDir, "pty.node")))) {
    // Bug cause: official node-pty 1.1.0 has no linux prebuild, and the old logic stuffed the @lydell platform package's
    // 1.2.0-beta.10 pty.node into the official 1.1.0 JS. The new native's resize takes 5 arguments,
    // while the old JS passes 3, so every remote terminal resize threw a Usage error and the size stuck at its initial value.
    // the platform package is itself the same-version node-pty's linux subset (lib + prebuild), so use the platform package wholesale,
    // guaranteeing JS and native come from the same package and version; darwin/win32, whose official packages already ship prebuilds, are unchanged.
    nativeSource = `@lydell/node-pty-${options.target}`;
    const platformDir = await findDependencyDir(
      dirname(resolve(options.workspaceNodeModulesDir)),
      nativeSource,
    );
    if (
      !platformDir ||
      !(await pathExists(join(platformDir, "prebuilds", options.target, "pty.node")))
    ) {
      throw new Error(`Missing node-pty prebuild for ${options.target}: install ${nativeSource}`);
    }
    if (!(await pathExists(join(platformDir, "lib", "index.js")))) {
      throw new Error(
        `${nativeSource} does not ship node-pty JS (lib/index.js); cannot pair its pty.node with matching JS`,
      );
    }
    nativeVersion = (await readPackageJson(platformDir))?.version;
    await rm(stagedDir, { recursive: true, force: true });
    await copyPackageDir(platformDir, stagedDir, (relativePath) =>
      isNodePtyRuntimePath(relativePath, options.target),
    );
  }
  assertNodePtyNativeMatchesJs({
    target: options.target,
    jsVersion: (await readPackageJson(stagedDir))?.version,
    nativeSource,
    nativeVersion,
  });
  const spawnHelperPath = join(prebuildDir, "spawn-helper");
  try {
    await access(spawnHelperPath);
    await chmod(spawnHelperPath, 0o755);
  } catch {
    // non-darwin platforms have no spawn-helper.
  }
}
