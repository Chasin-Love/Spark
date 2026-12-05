import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { execInRemoteContainer } from "#e2e/helpers/remote-docker-target";

// Real verification of an R7 remote environment restart (local Docker runner): after the container restarts all processes are gone, while the
// server.lock and status.json under run/ stay on disk, and PIDs are reassigned from low numbers. The case points the PID in the leftover files at
// a live process of the same user, reproducing "old PID got reused", then connects from Desktop.

const execFileAsync = promisify(execFile);

/** Remote account: SSH cases log in as dev, while the Docker transport executes as the container's default user root. */
export interface RemoteAccount {
  user: string;
  home: string;
}

export interface RemoteDaemonFiles {
  lock: Record<string, unknown> | null;
  status: Record<string, unknown> | null;
}

async function shAs(container: string, account: RemoteAccount, script: string): Promise<string> {
  return (
    await execInRemoteContainer(container, ["env", `HOME=${account.home}`, "sh", "-c", script], {
      user: account.user,
    })
  ).stdout;
}

/** Pre-install the remote side with the same archive Desktop is about to install and start the daemon, so the connection goes straight into ensureDaemon. */
export async function installAndStartRemoteDaemon(
  container: string,
  account: RemoteAccount,
  options: {
    desktopRoot: string;
    appVersion: string;
    /** Inject NODE_OPTIONS for the remote Supervisor/Core as a test seam; daemons started by update are stopped first. */
    nodeOptions?: string;
  },
): Promise<void> {
  await installRemoteServerArchive(container, account, options);
  await shAs(
    container,
    account,
    [
      "set -eu",
      ...(options.nodeOptions
        ? [
            `"$HOME/.spark/server/bin/zcode" stop --wait --server-root "$HOME/.spark/server" --json >/dev/null`,
          ]
        : []),
      // Pre-installing directly bypasses Desktop's ensureDaemon; without prepared keys, Core exits before entering the scenario under test.
      // Reuse the production startup entry to create the private credential key; writing arbitrary test keys or bypassing security checks is not allowed.
      `${options.nodeOptions ? `NODE_OPTIONS='${options.nodeOptions}' ` : ""}SPARK_SERVER_SKIP_SERVICE_REGISTRATION=1 "$HOME/.spark/server/bin/zcode" serve --daemon --prepare-credentials --server-root "$HOME/.spark/server" --json >/dev/null`,
    ].join("; "),
  );
}

/** Install the same archive Desktop is about to install to the remote `~/.spark/server`, without starting the daemon. */
export async function installRemoteServerArchive(
  container: string,
  account: RemoteAccount,
  options: { desktopRoot: string; appVersion: string },
): Promise<void> {
  const machine = (await shAs(container, account, "uname -m")).trim();
  const target = machine === "aarch64" ? "linux-arm64" : "linux-x64";
  const archive = resolve(
    options.desktopRoot,
    "mock-cdn/releases",
    options.appVersion,
    `zcode-server-${target}.tar.gz`,
  );
  const remoteArchive = `/tmp/e2e-zcode-server-${account.user}.tar.gz`;
  await execFileAsync("docker", ["cp", archive, `${container}:${remoteArchive}`], {
    maxBuffer: 16 * 1024 * 1024,
  });
  await execInRemoteContainer(container, ["chown", `${account.user}:`, remoteArchive], {
    user: "0",
  });
  await shAs(
    container,
    account,
    [
      "set -eu",
      'b="$HOME/.spark/server/.e2e-bootstrap"',
      'rm -rf "$b"',
      'mkdir -p "$b"',
      `tar -xzf ${remoteArchive} -C "$b" --strip-components=1`,
      // Daemons under WSL/Docker do not register an OS service, consistent with Desktop's Docker transport.
      // Callers that only install also start the user service directly; prepare the credential store first, same as a production update.
      `SPARK_SERVER_SKIP_SERVICE_REGISTRATION=1 "$b/bin/zcode" update --from-archive ${remoteArchive} --prepare-credentials --server-root "$HOME/.spark/server" --json >/dev/null`,
      `rm -rf "$b" ${remoteArchive}`,
    ].join("; "),
  );
}

export async function readRemoteDaemonFiles(
  container: string,
  account: RemoteAccount,
): Promise<RemoteDaemonFiles> {
  const read = async (name: string): Promise<Record<string, unknown> | null> => {
    try {
      return JSON.parse(
        await shAs(container, account, `cat "$HOME/.spark/server/run/${name}"`),
      ) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  return { lock: await read("server.lock"), status: await read("status.json") };
}

/** docker restart: all remote processes end, the filesystem is kept; wait for sshd to come back up. */
export async function restartRemoteContainer(container: string): Promise<void> {
  await execFileAsync("docker", ["restart", "--time", "1", container]);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const sshd = await execInRemoteContainer(container, ["pgrep", "-x", "sshd"], { user: "0" })
      .then(() => true)
      .catch(() => false);
    if (sshd) return;
    await new Promise<void>((done) => setTimeout(done, 200));
  }
  throw new Error(`容器 ${container} 重启后 30 秒内没有 sshd`);
}

/** Start an idle process of the same user, standing for "the old PID got reused by another process of the same user". Returns its PID. */
export async function spawnPidReuseHolder(
  container: string,
  account: RemoteAccount,
): Promise<number> {
  // Each account uses a different duration so pgrep can locate it uniquely.
  const seconds = account.user === "dev" ? 3601 : 3602;
  await execFileAsync("docker", [
    "exec",
    "--detach",
    "--user",
    account.user,
    container,
    "sleep",
    String(seconds),
  ]);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const pid = Number(
      (await shAs(container, account, `pgrep -n -f '^sleep ${seconds}$' || true`)).trim(),
    );
    if (Number.isInteger(pid) && pid > 0) return pid;
    await new Promise<void>((done) => setTimeout(done, 100));
  }
  throw new Error(`容器 ${container} 内没有找到 sleep ${seconds}`);
}

/**
 * Rewrite the PID in the stale lock to holderPid. When statusPid is holderPid, the status.json snapshot is still ready and
 * the PID is alive, so the probe reuses the old port (#14-#16); when it is a dead PID, the probe judges not ready and runs serve --daemon directly (#13).
 * When lockIdentity is given, also rewrite the lock's processIdentity, so the lock holder is judged the same process by process identity.
 */
export async function pointStaleDaemonFilesAt(
  container: string,
  account: RemoteAccount,
  pids: { lockPid: number; statusPid: number; lockIdentity?: string },
): Promise<void> {
  const replacePid = (file: string, pid: number) =>
    `sed -i -E '0,/"pid"[[:space:]]*:[[:space:]]*[0-9]+/s//"pid":${pid}/' "$HOME/.spark/server/run/${file}"`;
  await shAs(
    container,
    account,
    [
      "set -eu",
      replacePid("server.lock", pids.lockPid),
      replacePid("status.json", pids.statusPid),
      ...(pids.lockIdentity
        ? [
            `sed -i -E 's/"processIdentity":"[^"]*"/"processIdentity":"${pids.lockIdentity}"/' "$HOME/.spark/server/run/server.lock"`,
          ]
        : []),
    ].join("; "),
  );
}

/** kill -9 the Supervisor in the lock and the Core in the snapshot, simulating an abnormal death; return once both are gone. */
export async function killRemoteDaemon(container: string, account: RemoteAccount): Promise<void> {
  const files = await readRemoteDaemonFiles(container, account);
  const pids = [files.lock?.pid, files.status?.pid].filter(
    (pid): pid is number => typeof pid === "number" && pid > 0,
  );
  if (pids.length === 0) throw new Error(`容器 ${container} 内没有可结束的 daemon 进程`);
  await shAs(container, account, `kill -9 ${pids.join(" ")} 2>/dev/null || true`);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const alive = await Promise.all(pids.map((pid) => isRemotePidAlive(container, account, pid)));
    if (alive.every((value) => !value)) return;
    await new Promise<void>((done) => setTimeout(done, 100));
  }
  throw new Error(`容器 ${container} 内 daemon 进程 ${pids.join(",")} 10 秒内未退出`);
}

/**
 * Create a process that has exited but not been reaped (a zombie) and return its PID. The parent process execs into a sleep that does not reap children,
 * the same state as Supervisor/Core dying in a container where PID 1 does not reap children (ZCT-2117275161536565248).
 */
export async function spawnZombieProcess(
  container: string,
  account: RemoteAccount,
): Promise<number> {
  const seconds = account.user === "dev" ? 3603 : 3604;
  await execFileAsync("docker", [
    "exec",
    "--detach",
    "--user",
    account.user,
    container,
    "sh",
    "-c",
    `sleep 0.5 & exec sleep ${seconds}`,
  ]);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const zombie = Number(
      (
        await shAs(
          container,
          account,
          // The last check in the loop is false while the child has not exited; exit 0 explicitly and let the outer polling retry.
          `p=$(pgrep -n -f '^sleep ${seconds}$' || true); [ -n "$p" ] || exit 0; for c in $(pgrep -P "$p" || true); do [ "$(awk '{print $3}' /proc/$c/stat 2>/dev/null)" = Z ] && echo "$c"; done; exit 0`,
        )
      ).trim(),
    );
    if (Number.isInteger(zombie) && zombie > 0) return zombie;
    await new Promise<void>((done) => setTimeout(done, 100));
  }
  throw new Error(`容器 ${container} 内 10 秒内没有出现僵尸进程`);
}

/** Read the process identity by lock.ts's Linux rule: boot_id plus the starttime from /proc/<pid>/stat. */
export async function readRemoteProcessIdentity(
  container: string,
  account: RemoteAccount,
  pid: number,
): Promise<string> {
  // comm may contain spaces; as in lock.ts, count from after the last ")", and starttime is the 20th field after it.
  return (
    await shAs(
      container,
      account,
      `printf '%s:%s' "$(cat /proc/sys/kernel/random/boot_id)" "$(awk '{ s = $0; sub(/.*\\) /, "", s); split(s, f, " "); print f[20] }' /proc/${pid}/stat)"`,
    )
  ).trim();
}

/** When the remote uses systemd as PID 1 (`run-local-docker.mjs --systemd`), the SSH connection starts through the OS service path. */
export async function isRemoteSystemdTarget(container: string): Promise<boolean> {
  return await execInRemoteContainer(container, ["test", "-d", "/run/systemd/system"], {
    user: "0",
  })
    .then(() => true)
    .catch(() => false);
}

/**
 * After ready, kill -9 Core repeatedly until the Supervisor exhausts its crash budget and enters crash-loop-stopped (R3-ISSUE-031).
 * Wait for each new Core to come up before ending it, so every kill counts toward the crash budget. Returns the final status.json.
 */
export async function driveRemoteCrashLoop(
  container: string,
  account: RemoteAccount,
): Promise<Record<string, unknown> | null> {
  const deadline = Date.now() + 120_000;
  let lastKilled: number | undefined;
  while (Date.now() < deadline) {
    const { status } = await readRemoteDaemonFiles(container, account);
    if (status?.state === "crash-loop-stopped") return status;
    const pid = status?.pid;
    if (status?.state === "ready" && typeof pid === "number" && pid !== lastKilled) {
      await shAs(container, account, `kill -9 ${pid} 2>/dev/null || true`);
      lastKilled = pid;
    }
    await new Promise<void>((done) => setTimeout(done, 200));
  }
  throw new Error(`容器 ${container} 内 120 秒内未进入 crash-loop-stopped`);
}

export async function isRemotePidAlive(
  container: string,
  account: RemoteAccount,
  pid: number,
): Promise<boolean> {
  return (await shAs(container, account, `kill -0 ${pid} 2>/dev/null && echo alive || echo dead`))
    .trim()
    .startsWith("alive");
}
