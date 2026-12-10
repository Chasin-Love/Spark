import { spawn } from "node:child_process";

/** Confirm each real prompt one by one; a fixed sleep slows the uninstall and may feed two answers into the same stdin.once. */
export function runConfirmedProcess(
  command: string,
  args: string[],
  options: { prompts: readonly string[]; answer: string; timeoutMs: number },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let confirmed = 0;
    let cursor = 0;
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`确认进程超时：确认 ${confirmed}/${options.prompts.length}`));
    }, options.timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      const prompt = options.prompts[confirmed];
      if (prompt === undefined) return;
      const index = stdout.indexOf(prompt, cursor);
      if (index < 0) return;
      cursor = index + prompt.length;
      confirmed++;
      // Close the input after the last answer, so the CLI's stdin data listener can end naturally.
      if (confirmed === options.prompts.length) child.stdin.end(`${options.answer}\n`);
      else child.stdin.write(`${options.answer}\n`);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.on("error", reject);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0 || confirmed !== options.prompts.length) {
        reject(
          new Error(`确认进程退出 ${code}：确认 ${confirmed}/${options.prompts.length}；${stderr}`),
        );
      } else resolve({ stdout, stderr });
    });
  });
}
