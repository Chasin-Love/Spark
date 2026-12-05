import { spawn as spawnProcess } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { pathToFileURL } from "node:url";
import { spawn } from "node-pty";
import type { createToolSearchCliFixture } from "./toolsearch-cli-process.js";

let tuiBuild: Promise<void> | undefined;

/**
 * Build the `@spark/tui` dist that the CLI `tui` subcommand loads; built only once per worker.
 * Fix reason: `spark.cjs` treats `@spark/tui` as an external module and loads it from its `dist/index.js`; the desktop agent
 * build (scripts/build-desktop-agent-cli.mjs) does not produce that dist, so on a clean Windows CI workspace the TUI reports
 * `Cannot find module .../@spark/tui/dist/index.js` at startup (captured by the PTY), and the case only shows as "TUI did not finish
 * the first terminal frame". A stale local dist also runs an outdated TUI, so every run rebuilds it.
 */
export function ensureToolSearchTuiBuild(): Promise<void> {
  tuiBuild ??= new Promise<void>((resolveBuild, rejectBuild) => {
    const child = spawnProcess("pnpm", ["--filter", "@spark/tui", "build"], {
      cwd: resolve(process.cwd(), "../.."),
      stdio: "inherit",
      // On Windows pnpm is a .cmd wrapper script and must be started through a shell.
      shell: process.platform === "win32",
    });
    child.on("error", rejectBuild);
    child.on("exit", (code) =>
      code === 0 ? resolveBuild() : rejectBuild(new Error(`@spark/tui 构建失败，退出码 ${code}`)),
    );
  });
  return tuiBuild;
}

/** Real terminal input; does not replace the TUI renderer, submit handler or runtime. ensureToolSearchTuiBuild() must run before calling. */
export function startToolSearchTerminal(
  fixture: Awaited<ReturnType<typeof createToolSearchCliFixture>>,
  args: string[],
) {
  // The in-repo TUI is an external workspace module depending on shared packages' TS entries; tsx is used to resolve source imports.
  const tsx = pathToFileURL(createRequire(join(process.cwd(), "package.json")).resolve("tsx")).href;
  const terminal = spawn(
    process.execPath,
    ["--import", tsx, fixture.cliPath, "tui", ...args, "--no-browser", "--locale", "en-US"],
    {
      name: "xterm-256color",
      // The system ConPTY closes the output pipe before returning the exit code; use node-pty's bundled version so exit events stay complete.
      useConptyDll: process.platform === "win32",
      cols: 140,
      rows: 40,
      cwd: fixture.workspace,
      env: { ...fixture.env, TERM: "xterm-256color" },
    },
  );
  let output = "";
  let exited = false;
  terminal.onData((data) => {
    output += data;
  });
  const done = new Promise<number>((resolve) =>
    terminal.onExit(({ exitCode }) => {
      exited = true;
      resolve(exitCode);
    }),
  );
  return {
    done,
    output: () => stripVTControlCharacters(output),
    // ConPTY's capability probe also emits the synchronized-frame end sequence; only the input box placeholder proves the TUI accepts input.
    ready: () => stripVTControlCharacters(output).includes("Type a prompt"),
    frameCount: () => output.split("\x1b[?2026l").length - 1,
    write: (text: string) => terminal.write(text),
    async close() {
      if (!exited) terminal.kill();
      await done;
      const capture = process.env.E2E_PROVIDER_CAPTURE_PATH;
      if (capture) await writeFile(`${capture}.pty-${terminal.pid}.txt`, output);
    },
  };
}
