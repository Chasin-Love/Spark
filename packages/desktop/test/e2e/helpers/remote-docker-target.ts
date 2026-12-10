import { spawn } from "node:child_process";
import { connect } from "node:net";

// Remote container operation helper: both the local Docker runner and the server runner inject SPARK_E2E_SSH_CONTAINER,
// Cases use these helpers to read and write files inside the container, inject permission faults, and simulate device offline/recovery, regardless of the running host.
// Runs as the dev user by default (the user the remote zcode-server runs as), so permission faults affect the product for real.

export interface RemoteContainerExecOptions {
  /** User inside the container, default dev; pass "0" when root is needed. */
  user?: string;
  /** Content passed in via stdin. */
  input?: string;
}

export interface RemoteContainerExecResult {
  stdout: string;
  stderr: string;
}

/** Reads the container name injected by the runner; when missing, the case needs a local Docker runner or the server queue. */
export function readRemoteDockerContainer(caseMarker: string): string {
  const container = process.env.SPARK_E2E_SSH_CONTAINER?.trim();
  if (!container) {
    throw new Error(
      `${caseMarker}: 缺少 SPARK_E2E_SSH_CONTAINER；请用本机 Docker 远端 runner 或服务器队列运行`,
    );
  }
  return container;
}

function runDocker(args: string[], input?: string): Promise<RemoteContainerExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    if (input !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(input);
    }
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else
        reject(
          new Error(`docker ${args.join(" ").slice(0, 200)} 退出码 ${code}: ${stderr.trim()}`),
        );
    });
  });
}

/** Execute a command inside the container (argv form, no shell joining). Non-zero exit codes throw. */
export function execInRemoteContainer(
  container: string,
  command: string[],
  options: RemoteContainerExecOptions = {},
): Promise<RemoteContainerExecResult> {
  return runDocker(
    [
      "exec",
      ...(options.input === undefined ? [] : ["--interactive"]),
      "--user",
      options.user ?? "dev",
      container,
      ...command,
    ],
    options.input,
  );
}

export async function readRemoteContainerFile(container: string, path: string): Promise<string> {
  return (await execInRemoteContainer(container, ["cat", "--", path])).stdout;
}

/** Write a file inside the container (parent directories created automatically), used to preset content that already exists remotely. */
export async function writeRemoteContainerFile(
  container: string,
  path: string,
  content: string,
): Promise<void> {
  await execInRemoteContainer(
    container,
    ["sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", path],
    { input: content },
  );
}

/** Entry names in a directory (including hidden ones, sorted); throws when the directory does not exist. */
export async function listRemoteContainerDirectory(
  container: string,
  path: string,
): Promise<string[]> {
  const { stdout } = await execInRemoteContainer(container, ["ls", "-A1", "--", path]);
  return stdout.split("\n").filter(Boolean).sort();
}

export async function remoteContainerPathExists(container: string, path: string): Promise<boolean> {
  try {
    await execInRemoteContainer(container, ["test", "-e", path]);
    return true;
  } catch {
    return false;
  }
}

/** Change permissions, e.g. `chmodRemoteContainerPath(c, "a-w", dir)` to cause write failures; cases must restore them at the end. */
export async function chmodRemoteContainerPath(
  container: string,
  mode: string,
  path: string,
  options: { recursive?: boolean } = {},
): Promise<void> {
  await execInRemoteContainer(container, [
    "chmod",
    ...(options.recursive ? ["-R"] : []),
    mode,
    "--",
    path,
  ]);
}

/** Take the device offline: stop the container (sshd and the remote zcode-server stop with it; files inside the container are kept). */
export async function takeRemoteDeviceOffline(container: string): Promise<void> {
  await runDocker(["stop", "--time", "2", container]);
}

/**
 * Bring the device back: start the container and wait for sshd to emit its handshake banner. The runner fixes the port into -p,
 * so the host port is unchanged after container stop/start and cases can keep using the original SPARK_E2E_SSH_PORT.
 */
export async function bringRemoteDeviceOnline(
  container: string,
  target: { host: string; port: number; timeoutMs?: number },
): Promise<void> {
  await runDocker(["start", container]);
  const deadline = Date.now() + (target.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (await readSshBanner(target.host, target.port)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`远端容器 ${container} 重新启动后 sshd 未就绪：${target.host}:${target.port}`);
}

function readSshBanner(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(2_000, () => finish(false));
    socket.once("data", (chunk) => finish(chunk.toString().startsWith("SSH-")));
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(false));
  });
}
