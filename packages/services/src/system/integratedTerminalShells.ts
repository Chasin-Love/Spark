import type { IntegratedTerminalShellOption } from "@spark/shared";
import { discoverWindowsGitBash, type WindowsGitBashDiscoveryOptions } from "@spark/shared/node";

export async function listIntegratedTerminalShellOptions(options: {
  env: NodeJS.ProcessEnv;
  gitBashDiscovery?: Omit<WindowsGitBashDiscoveryOptions, "env" | "platform" | "isExecutable">;
  isExecutable?: WindowsGitBashDiscoveryOptions["isExecutable"];
  platform: NodeJS.Platform;
}): Promise<IntegratedTerminalShellOption[]> {
  if (options.platform !== "win32") {
    return [];
  }

  const shellOptions: IntegratedTerminalShellOption[] = [createCommandPromptOption(options.env)];
  // The old duplicated fixed-directory/PATH discovery missed non-standard installs; shared discovery fixes the missed detection, while selection and source mapping stay unchanged.
  const gitBash = await discoverWindowsGitBash({
    ...options.gitBashDiscovery,
    env: options.env,
    isExecutable: options.isExecutable,
    platform: options.platform,
  });
  if (gitBash) {
    shellOptions.push({
      dialect: "git-bash",
      id: `git-bash:${gitBash.path}`,
      label: "Git Bash",
      path: gitBash.path,
      source: gitBash.source,
    });
  }

  return shellOptions;
}

function createCommandPromptOption(env: NodeJS.ProcessEnv): IntegratedTerminalShellOption {
  const path = getWindowsEnvValue(env, "ComSpec")?.trim() || "cmd.exe";
  return {
    dialect: "cmd",
    id: `cmd:${path}`,
    label: "CMD",
    path,
    source: "system",
  };
}

function getWindowsEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const lowerKey = key.toLowerCase();
  const match = Object.keys(env).find((envKey) => envKey.toLowerCase() === lowerKey);
  return match ? env[match] : undefined;
}
