import { spawn } from "node:child_process";
import { join } from "node:path";
import { createServiceLogger } from "@spark/services/node";
import { runtimeIdentitySchema, type ReleaseManifest, type RuntimeIdentity } from "../contracts.js";
import { requestControl } from "../ipc/controlClient.js";
import type { ServerLayout } from "./paths.js";
import { ReleaseManager } from "./releaseManager.js";
import { stopSupervisorAndWait } from "./shutdownWait.js";
import type { UpdateDaemonHandoff } from "./updateCommand.js";

const DAEMON_START_TIMEOUT_MS = 45_000;
const MAX_DIAGNOSTIC_CHARS = 16_384;
const log = createServiceLogger("server-update-handoff");

interface ProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface UpdateHandoffProcessBoundary {
  stopDaemon(layout: ServerLayout): Promise<void>;
  startDaemon(layout: ServerLayout, release: ReleaseManifest): Promise<void>;
  readRuntimeIdentity(layout: ServerLayout): Promise<RuntimeIdentity>;
}

function appendDiagnostic(current: string, chunk: unknown): string {
  return `${current}${String(chunk)}`.slice(-MAX_DIAGNOSTIC_CHARS);
}

async function runDaemonLauncher(
  layout: ServerLayout,
  release: ReleaseManifest,
): Promise<ProcessResult> {
  const runtimeRoot = join(release.releaseDir, "runtime");
  const runtimeNode = join(runtimeRoot, process.platform === "win32" ? "node.exe" : "node");
  const serverCli = join(runtimeRoot, "server-cli.js");
  const child = spawn(
    runtimeNode,
    [serverCli, "serve", "--daemon", "--server-root", layout.serverRoot, "--json"],
    {
      env: {
        ...process.env,
        SPARK_DATA_BASE_DIR: layout.dataBaseDir,
        SPARK_SERVER_ROOT: layout.serverRoot,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout = appendDiagnostic(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendDiagnostic(stderr, chunk);
  });
  return await new Promise<ProcessResult>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGTERM");
      reject(
        new Error(
          `Timed out starting Spark Server daemon from ${release.releaseId ?? release.version}`,
        ),
      );
    }, DAEMON_START_TIMEOUT_MS);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve({ exitCode, signal, stdout, stderr });
    });
  });
}

async function startDaemon(layout: ServerLayout, release: ReleaseManifest): Promise<void> {
  const result = await runDaemonLauncher(layout, release);
  if (result.exitCode === 0) return;
  const diagnostic = result.stderr.trim() || result.stdout.trim();
  throw new Error(
    diagnostic ||
      `Spark Server daemon launcher exited code=${result.exitCode ?? "null"} signal=${result.signal ?? "none"}`,
  );
}

async function readRuntimeIdentity(layout: ServerLayout): Promise<RuntimeIdentity> {
  return runtimeIdentitySchema.parse(
    await requestControl(layout.controlEndpoint, { command: "runtime-identity" }),
  );
}

function assertTargetRuntimeIdentity(target: ReleaseManifest, identity: RuntimeIdentity): void {
  const mismatches: string[] = [];
  if (identity.supervisorVersion !== target.version) {
    mismatches.push(`Supervisor=${identity.supervisorVersion}`);
  }
  if (identity.activeReleaseVersion !== target.version) {
    mismatches.push(`active=${identity.activeReleaseVersion ?? "missing"}`);
  }
  if (identity.coreVersion !== target.version) {
    mismatches.push(`Core=${identity.coreVersion ?? "missing"}`);
  }
  if (target.releaseId) {
    if (identity.supervisorReleaseId !== target.releaseId) {
      mismatches.push(`Supervisor release=${identity.supervisorReleaseId ?? "missing"}`);
    }
    if (identity.activeReleaseId !== target.releaseId) {
      mismatches.push(`active release=${identity.activeReleaseId ?? "missing"}`);
    }
    if (identity.coreReleaseId !== target.releaseId) {
      mismatches.push(`Core release=${identity.coreReleaseId ?? "missing"}`);
    }
  }
  if (mismatches.length > 0) {
    throw new Error(
      `Updated daemon did not converge to ${target.releaseId ?? target.version}: ${mismatches.join(", ")}`,
    );
  }
}

async function rollbackHandoff(
  boundary: UpdateHandoffProcessBoundary,
  input: {
    layout: ServerLayout;
    previous: ReleaseManifest | null;
  },
  cause: unknown,
): Promise<never> {
  if (!input.previous) {
    throw new Error("Updated daemon failed to start and no previous release is available", {
      cause,
    });
  }
  try {
    log.warn("target daemon handoff failed, restoring previous release", {
      previousReleaseId: input.previous.releaseId,
    });
    await boundary.stopDaemon(input.layout);
    await new ReleaseManager(input.layout).restoreCurrent(input.previous);
    await boundary.startDaemon(input.layout, input.previous);
  } catch (rollbackError) {
    throw new AggregateError(
      [cause, rollbackError],
      "Updated daemon handoff and previous release rollback both failed",
    );
  }
  throw new Error("Updated daemon handoff failed; previous release was restored", { cause });
}

export function createUpdateDaemonHandoff(
  boundary: UpdateHandoffProcessBoundary = {
    stopDaemon: (layout) => stopSupervisorAndWait(layout, "update handoff"),
    startDaemon,
    readRuntimeIdentity,
  },
): UpdateDaemonHandoff {
  return {
    async converge(input): Promise<void> {
      // Bug cause: apply-update only swapped Core, and after it returned success the old Supervisor stayed resident long-term, while fallback
      // environments have no service manager to trigger the next process lifecycle. The success boundary must include Supervisor restart and
      // release identity validation; a new Core ready can no longer count as the whole daemon having updated.
      log.info("stopping previous daemon for update handoff", {
        previousReleaseId: input.previous?.releaseId,
        targetReleaseId: input.target.releaseId,
      });
      await boundary.stopDaemon(input.layout);
      try {
        await boundary.startDaemon(input.layout, input.target);
        assertTargetRuntimeIdentity(input.target, await boundary.readRuntimeIdentity(input.layout));
        log.info("updated daemon runtime converged", {
          targetReleaseId: input.target.releaseId,
          version: input.target.version,
        });
      } catch (error) {
        await rollbackHandoff(boundary, input, error);
      }
    },
  };
}
