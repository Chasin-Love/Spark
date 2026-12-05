import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SOURCE_SERVER_REMOTE_RELEASE_TARGETS,
  beginSourceServerRemoteReleaseGeneration,
  collectSourceServerRemoteReleaseArchives,
} from "./remoteAssetRelease.js";

async function run(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    // Bug cause: on Windows, pnpm exists only as a .cmd/.ps1 shim, which Node cannot resolve without a shell,
    // so spawn("pnpm") ENOENTs outright; e2e onPrepare's automatic prepare:remote-assets went fatal over it.
    // consistent with wdio.conf.ts runPnpmWorkspaceCommand: only on Windows, let the shell resolve the shim;
    // current arguments contain no spaces and need no extra escaping.
    const child = spawn(command, [...args], {
      cwd,
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    child.once("error", rejectPromise);
    child.once("exit", (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${command} ${args.join(" ")} exited with code ${code}`));
    });
  });
}

async function main(): Promise<void> {
  const linuxOnly = process.argv.slice(2).includes("--linux");
  // E2E onPrepare already passed it in when building the agent bundle this round: all targets reuse it instead of building a second round.
  const callerBuiltAgent = process.argv.slice(2).includes("--skip-agent-build");
  const targets = linuxOnly
    ? SOURCE_SERVER_REMOTE_RELEASE_TARGETS.filter((target) => target.startsWith("linux-"))
    : SOURCE_SERVER_REMOTE_RELEASE_TARGETS;
  const env = { ...process.env };
  if (linuxOnly) {
    // the Linux dev entry shares production defaults with dev:desktop, keeping the remote model config from falling back to test.
    // the original all-platform entry keeps following the generic builder's environment selection rules.
    const zcodeEnv = env.SPARK_ENV?.trim().toLowerCase() || "production";
    if (zcodeEnv !== "test" && zcodeEnv !== "production") {
      throw new Error(`Invalid SPARK_ENV for prepare:remote-assets:linux: ${zcodeEnv}`);
    }
    env.SPARK_ENV = zcodeEnv;
  }
  const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const repoRoot = resolve(packageRoot, "../..");
  const { version } = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as {
    version: string;
  };
  const versionReleaseDir = join(repoRoot, "packages/desktop/mock-cdn/releases", version);
  await beginSourceServerRemoteReleaseGeneration({ versionReleaseDir });
  await run("pnpm", ["--filter", "@spark/server-cli", "build"], repoRoot, env);
  for (const [index, target] of targets.entries()) {
    await run(
      "pnpm",
      [
        "--filter",
        "@spark/server-cli",
        "exec",
        "tsx",
        "src/packaging/stageCli.ts",
        "--target",
        target,
        ...(linuxOnly ? ["--skip-component-archives"] : []),
        ...(index === 0 && !callerBuiltAgent ? [] : ["--skip-agent-build"]),
      ],
      repoRoot,
      env,
    );
  }
  const collected = await collectSourceServerRemoteReleaseArchives({
    distReleaseDir: join(packageRoot, "dist-release"),
    versionReleaseDir,
    version,
    targets,
  });
  for (const path of collected) console.log(`[source-server-release] ${path}`);
}

await main();
