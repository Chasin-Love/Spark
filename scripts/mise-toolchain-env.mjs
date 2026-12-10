import { delimiter, dirname } from "node:path";

/**
 * Make every child process use the same Node runtime as the launcher.
 *
 * `mise run` executes TOML tasks through a shell; when another Node appears
 * earlier in the child shell's PATH, pnpm starts package scripts with the wrong runtime,
 * even when the task itself already selected the right version via mise. Putting the launcher's Node directory first
 * pins the whole child-process chain without depending on the user's home directory layout.
 */
export function withPinnedNodePath(env, nodeExecutablePath) {
  const nodeDirectory = dirname(nodeExecutablePath);
  // Windows Node environment objects usually use `Path`; reading only the uppercase `PATH` would drop the pnpm.cmd
  // directory from the child process environment and make dev:desktop's internal pnpm calls fail.
  const pathKey = typeof env.PATH === "string" ? "PATH" : "Path";
  const existingPath = typeof env[pathKey] === "string" ? env[pathKey] : "";
  const pathEntries = existingPath
    .split(delimiter)
    .filter(Boolean)
    .filter((entry) => entry !== nodeDirectory);

  return {
    ...env,
    [pathKey]: [nodeDirectory, ...pathEntries].join(delimiter),
  };
}
