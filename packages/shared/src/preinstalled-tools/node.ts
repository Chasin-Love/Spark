import { isAbsolute, join } from "node:path";
import {
  preinstalledToolsReleaseSchema,
  preinstalledToolIdSchema,
  type PreinstalledToolsRelease,
} from "@spark/shared/preinstalled-tools";

/** The publish root is independent of the catalog, and the Host can inject a fixed directory before resources are prepared. */
export function resolvePreinstalledToolsPaths(input: {
  dataRoot: string;
  release: PreinstalledToolsRelease;
}) {
  if (!isAbsolute(input.dataRoot)) throw new Error("The preinstalled tools data root must be an absolute path");
  const rootDir = join(
    input.dataRoot,
    "preinstalled-tools",
    preinstalledToolsReleaseSchema.parse(input.release),
  );
  return { rootDir, binDir: join(rootDir, "bin"), toolsDir: join(rootDir, "tools") };
}
export function resolvePreinstalledToolsBinDir(input: {
  dataRoot: string;
  release: PreinstalledToolsRelease;
}): string {
  return resolvePreinstalledToolsPaths(input).binDir;
}
/** Each tool writes only its own publication point, version and temporary directory; the entry directory is rebuilt uniformly by the coordinator. */
export function resolvePreinstalledToolPaths(input: {
  dataRoot: string;
  release: PreinstalledToolsRelease;
  toolId: string;
}) {
  const paths = resolvePreinstalledToolsPaths(input);
  const rootDir = join(paths.toolsDir, preinstalledToolIdSchema.parse(input.toolId));
  return {
    rootDir,
    binDir: paths.binDir,
    recordPath: join(rootDir, "installation.json"),
    versionsDir: join(rootDir, "versions"),
    stagingDir: join(rootDir, "staging"),
  };
}

export {
  PreinstalledToolRewriteError,
  rewritePreinstalledToolBytes,
} from "#src/preinstalled-tools/rewrite-bytes.js";
