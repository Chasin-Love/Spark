import { spawnSync } from "node:child_process";

const windowsShellCommandPattern = /\.(cmd|bat)$/i;
const windowsShellCommandNames = new Set(["npm", "pnpm"]);

export function resolveSpawnRuntimeOptions(command, platform = process.platform) {
  if (
    platform === "win32" &&
    (windowsShellCommandPattern.test(command) || windowsShellCommandNames.has(command))
  ) {
    return {
      // On Windows runners a bare `pnpm` / `npm` is also provided through a cmd shim.
      // Previously the command name was rewritten to `pnpm.cmd` first, which dropped some `pnpm exec` scenarios back into the wrong package cwd,
      // and ended up resolving the tsup entry to scripts/src/... with "Cannot find src/main/index.ts".
      // The original command name is kept here; the shell/cmd.exe is left to resolve the shim, avoiding another change to pnpm's package context.
      shell: true,
    };
  }

  return {};
}

// With shell:true Node only joins args into the command line with spaces, without escaping (the DEP0190 warning).
// On Windows, when the repo path contains spaces (e.g. E:\Z Code\...), cmd splits the pnpm --dir path at the space
// into E:\Z and reports ENOENT: lstat. Here, arguments containing spaces get double quotes per cmd.exe rules;
// space-free arguments are untouched, so existing space-free paths and CI behavior are unaffected.
export function quoteArgsForWindowsShell(args) {
  return args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg));
}

// With shell:true Node 24 warns (DEP0190) when args are passed separately. Node only joins them with
// spaces anyway, so joining here ourselves gives the same command line without the warning.
export function joinForShell(command, args, shell) {
  return shell ? [[command, ...args].join(" "), []] : [command, args];
}

export function runCommand(command, args, options = {}) {
  const runtimeOptions = resolveSpawnRuntimeOptions(command);
  const spawnArgs = runtimeOptions.shell ? quoteArgsForWindowsShell(args) : args;
  const [spawnCommand, spawnArgv] = joinForShell(command, spawnArgs, runtimeOptions.shell);
  const result = spawnSync(spawnCommand, spawnArgv, {
    stdio: "inherit",
    ...options,
    ...runtimeOptions,
  });

  if (result.error) {
    throw result.error;
  }

  if (typeof result.status === "number" && result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with code ${result.status}`);
  }

  return result;
}

export function runCommandAndReadStdout(command, args, options = {}) {
  const runtimeOptions = resolveSpawnRuntimeOptions(command);
  const spawnArgs = runtimeOptions.shell ? quoteArgsForWindowsShell(args) : args;
  const [spawnCommand, spawnArgv] = joinForShell(command, spawnArgs, runtimeOptions.shell);
  const result = spawnSync(spawnCommand, spawnArgv, {
    encoding: "utf8",
    ...options,
    ...runtimeOptions,
  });

  if (result.error) {
    throw result.error;
  }

  if (typeof result.status === "number" && result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with code ${result.status}`);
  }

  return result.stdout;
}
