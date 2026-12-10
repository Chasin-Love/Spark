import { execFile, spawn } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

// Non-CLI processes (Electron/Host, storage preparation Worker) only load the module; the original entry is not intercepted.
if (process.argv.includes("app-server") && process.argv.includes("--stdio")) {
  // A transparent stdio proxy preloaded only by this group's WDIO. The real Host/CLI does the saving, parsing and execution;
  // the fault sits at the transport boundary, does not modify business objects, and does not record other RPCs' auth or model credentials.
  // WDIO injects preloads as file:// URLs (Windows rejects bare absolute paths), so strip them in the same form here.
  const preload = `--import=${JSON.stringify(import.meta.url)}`;
  const child = spawn(process.execPath, process.argv.slice(1), {
    stdio: ["pipe", "pipe", "inherit"],
    // Remove only the current proxy preload, keeping other Node options like coverage collection, preventing recursive proxy startup.
    env: {
      ...process.env,
      NODE_OPTIONS: (process.env.NODE_OPTIONS ?? "").replace(preload, "").trim(),
    },
  });
  const root = process.env.SPARK_E2E_ARTIFACT_DIR;
  const control = join(root, "subagent-config-control.json");
  const log = join(root, `subagent-config-rpc-${child.pid}.jsonl`);
  // Fix reason: on Windows the CLI is created in a Job by a native helper exclusive to each CLI (forge-runtime-host.exe),
  // so process.ppid is the helper, not Host, and the "two CLIs belong to the same Host" assertion would false-positive. When the parent is that helper,
  // walk up one more level (the helper is started directly by Host); other platforms and non-helper parents keep process.ppid.
  const hostPid =
    process.platform === "win32"
      ? new Promise((resolveHostPid) =>
          execFile(
            "powershell.exe",
            [
              "-NoProfile",
              "-Command",
              `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${process.ppid}"; "$($p.Name)|$($p.ParentProcessId)"`,
            ],
            { windowsHide: true },
            (error, stdout) => {
              const [name, parentPid] = String(stdout).trim().split("|");
              resolveHostPid(
                !error && name?.toLowerCase() === "forge-runtime-host.exe" && Number(parentPid) > 0
                  ? Number(parentPid)
                  : process.ppid,
              );
            },
          ),
        )
      : Promise.resolve(process.ppid);
  const pending = new Map();
  let outbound = Promise.resolve(),
    inbound = Promise.resolve();
  const writeLog = async (event) =>
    appendFile(
      log,
      JSON.stringify({
        time: Date.now(),
        pid: child.pid,
        hostPid: await hostPid,
        cwd: process.cwd(),
        ...event,
      }) + "\n",
    );
  createInterface({ input: child.stdout }).on("line", (line) => {
    outbound = outbound
      .then(async () => {
        let frame;
        try {
          frame = JSON.parse(line);
        } catch {
          process.stdout.write(line + "\n");
          return;
        }
        if (frame.method === "subagents/readRuntimeConfig") {
          const state = JSON.parse(await readFile(control, "utf8").catch(() => "{}"));
          const sessionId = frame.params.sessionId;
          const failed = state.failedSessionIds?.includes(sessionId) === true;
          await writeLog({ kind: "read", sessionId, failed });
          // Reload no longer blocks RPC; the shutdown case holds the request pending at the test transport boundary and independently verifies real disconnect cancel.
          if (state.heldSessionIds?.includes(sessionId)) {
            await writeLog({ kind: "held", sessionId });
            return;
          }
          if (failed) {
            child.stdin.write(
              JSON.stringify({
                id: frame.id,
                error: { code: -32603, message: "E2E_CONFIG_UNAVAILABLE" },
              }) + "\n",
            );
            return;
          }
          pending.set(frame.id, sessionId);
        }
        process.stdout.write(line + "\n");
      })
      .catch((error) => {
        process.stderr.write(String(error));
        process.exitCode = 1;
        child.kill();
      });
  });
  createInterface({ input: process.stdin })
    .on("line", (line) => {
      inbound = inbound
        .then(async () => {
          const frame = JSON.parse(line);
          if (pending.has(frame.id)) {
            await writeLog({
              kind: "snapshot",
              sessionId: pending.get(frame.id),
              snapshot: frame.result,
              error: frame.error,
            });
            pending.delete(frame.id);
          }
          child.stdin.write(line + "\n");
        })
        .catch((error) => {
          process.stderr.write(String(error));
          process.exitCode = 1;
          child.kill();
        });
    })
    .on("close", () => {
      void inbound.then(() => child.stdin.end());
    });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code) => {
    void Promise.all([inbound, outbound]).finally(() => process.exit(code ?? 1));
  });
  // While waiting for the proxy child process to exit in the preload stage, the current process's intended CLI entry must not run again.
  await new Promise(() => {});
}
