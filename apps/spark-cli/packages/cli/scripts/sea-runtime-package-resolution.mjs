import { createRequire } from "node:module";
import { access, readFile } from "node:fs/promises";
import { dirname, posix, resolve } from "node:path";

export function placeRuntimePackage({ packageName, packageDirectory, fromAssetPath, placements }) {
  // The original collector deduped only by package name, collapsing the Zod 3 of contracts and the Zod 4 of shared into the same package.
  // Reuses the same physical package following the consumer Node lookup order; conflicting versions go into the consumer-own node_modules.
  let directory = fromAssetPath;
  while (true) {
    const candidate = posix.join(directory, "node_modules", packageName);
    const existing = placements.get(candidate);
    if (existing) {
      if (existing === packageDirectory) return undefined;
      break;
    }
    if (directory === ".") break;
    directory = posix.dirname(directory);
  }
  const rootPath = posix.join("node_modules", packageName);
  const assetPath = placements.has(rootPath)
    ? posix.join(fromAssetPath, "node_modules", packageName)
    : rootPath;
  placements.set(assetPath, packageDirectory);
  return assetPath;
}

export const resolveRuntimePackageDirectory = async ({
  fromDirectory,
  packageName,
  root,
  workspacePackageDirectories,
}) => {
  const workspacePackageDirectory = workspacePackageDirectories.get(packageName);
  if (workspacePackageDirectory) {
    const directory = workspacePackageDirectory;
    await assertPackageDirectory(packageName, directory);
    // The original check required dist/index.js. After shared came to depend on session-control, session-control entered the TUI closure;
    // but it only has subpath exports and never generates dist/index.js, so build:sea necessarily failed.
    // The SEA runtime only loads @spark/tui/dist/index.js (esbuild has inlined all @spark/* sources),
    // and the dist of other workspace packages in the closure is never loaded, so here we only confirm the package is built, without validating a specific entry.
    if (!(await exists(resolve(directory, "dist")))) {
      throw new Error(
        `Missing ${packageName} dist files. Run \`pnpm build:sea:prepare\` from the repository root before \`pnpm sea\`.`,
      );
    }
    return directory;
  }

  const require = createRequire(resolve(fromDirectory ?? root, "package.json"));
  try {
    try {
      return dirname(require.resolve(`${packageName}/package.json`));
    } catch (error) {
      if (error?.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
        throw error;
      }
      return await findPackageRoot(require.resolve(packageName), packageName);
    }
  } catch (error) {
    const packageDirectory = await resolvePackageRootFromNodeModules({
      fromDirectory,
      packageName,
      root,
    });
    if (packageDirectory) {
      return packageDirectory;
    }
    throw new Error(
      `Missing SEA TUI runtime package ${packageName}. Run \`pnpm install\` and try again.`,
      {
        cause: error,
      },
    );
  }
};

const resolvePackageRootFromNodeModules = async ({ fromDirectory, packageName, root }) => {
  const packagePathSegments = packageName.split("/");

  for (const directory of ancestorDirectories(resolve(fromDirectory ?? root))) {
    const packageDirectory = resolve(directory, "node_modules", ...packagePathSegments);
    if (await exists(resolve(packageDirectory, "package.json"))) {
      return packageDirectory;
    }
  }

  return undefined;
};

function* ancestorDirectories(startDirectory) {
  let directory = startDirectory;

  while (true) {
    yield directory;
    const parentDirectory = dirname(directory);
    if (parentDirectory === directory) {
      return;
    }
    directory = parentDirectory;
  }
}

const findPackageRoot = async (entryPath, packageName) => {
  let directory = dirname(entryPath);

  while (directory !== dirname(directory)) {
    const packageJsonPath = resolve(directory, "package.json");
    if (await exists(packageJsonPath)) {
      const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
      if (packageJson.name === packageName) {
        return directory;
      }
    }
    directory = dirname(directory);
  }

  throw new Error(`Could not find package root for ${packageName} from ${entryPath}`);
};

const assertPackageDirectory = async (packageName, directory) => {
  if (!(await exists(resolve(directory, "package.json")))) {
    throw new Error(`Missing package.json for ${packageName} at ${directory}`);
  }
};

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
