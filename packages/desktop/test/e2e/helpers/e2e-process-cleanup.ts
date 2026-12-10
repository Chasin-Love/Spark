import { execFile, execFileSync } from "node:child_process";

const E2E_RUN_ID_ARG_NAME = "--forge-e2e-run-id";
const E2E_HOME_ARG_NAME = "--forge-e2e-home";
const E2E_PROCESS_SCAN_MAX_BUFFER_BYTES = 20 * 1024 * 1024;

export interface E2EProcessInfo {
  command: string;
  pid: number;
  ppid: number;
}

export interface E2EProcessCleanupIdentity {
  chromiumProfileRootDir?: string;
  currentPid?: number;
  homeDir: string;
  /**
   * Wrapping up a full run needs to reclaim leftover ChromeDriver; but a single reload must keep the driver alive to reuse
   * the same WDIO service. Callers can disable this parent-chain backfill, avoiding the exit barrier mistakenly waiting for the driver to exit itself.
   */
  includeChromeDriverAncestors?: boolean;
  rootPids?: number[];
  runId?: string | null;
}

export interface E2EProcessScanOptions {
  platform?: NodeJS.Platform;
  runCommand?: (command: string, args: string[]) => string;
}

export interface E2EAsyncProcessScanOptions {
  platform?: NodeJS.Platform;
  runCommand?: (command: string, args: string[]) => Promise<string>;
}

export function buildE2ERunIdArg(runId: string) {
  return `${E2E_RUN_ID_ARG_NAME}=${runId}`;
}

export function createWindowsE2EHomeMarkerArg(homeDir: string) {
  return `${E2E_HOME_ARG_NAME}=${homeDir}`;
}

export function buildWindowsTaskkillArgs(pids: number[]) {
  const uniquePids = [...new Set(pids)].filter((pid) => Number.isInteger(pid) && pid > 0);
  return [...uniquePids.flatMap((pid) => ["/PID", String(pid)]), "/T", "/F"];
}

export function collectWindowsE2EProcessTreePids(
  output: string,
  identity: E2EProcessCleanupIdentity,
) {
  return collectE2EProcessTreePids(parseWindowsProcessRows(output), identity);
}

export function listE2EProcessTreePids(
  identity: E2EProcessCleanupIdentity,
  options: E2EProcessScanOptions = {},
) {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? runProcessScanCommand;
  if (platform === "win32") {
    return collectWindowsE2EProcessTreePids(runWindowsProcessScan(runCommand), identity);
  }
  return collectE2EProcessTreePids(
    parsePosixProcessRows(runCommand("ps", ["-axo", "pid=,ppid=,command="])),
    identity,
  );
}

export async function listSystemProcesses(
  options: E2EAsyncProcessScanOptions = {},
): Promise<E2EProcessInfo[]> {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? runProcessScanCommandAsync;
  return platform === "win32"
    ? parseWindowsProcessRows(await runWindowsProcessScanAsync(runCommand))
    : parsePosixProcessRows(await runCommand("ps", ["-axo", "pid=,ppid=,command="]));
}

export function collectProcessTreeByRootPids(
  processes: E2EProcessInfo[],
  rootPids: number[],
): E2EProcessInfo[] {
  const processPids = new Set(processes.map((item) => item.pid));
  const targetPids = new Set(
    rootPids.filter((pid) => Number.isInteger(pid) && pid > 0 && processPids.has(pid)),
  );

  let changed = true;
  while (changed) {
    changed = false;
    for (const item of processes) {
      if (!targetPids.has(item.pid) && targetPids.has(item.ppid)) {
        targetPids.add(item.pid);
        changed = true;
      }
    }
  }

  return processes
    .filter((item) => targetPids.has(item.pid))
    .sort((left, right) => left.pid - right.pid);
}

export function collectE2EProcessTreePids(
  processes: E2EProcessInfo[],
  identity: E2EProcessCleanupIdentity,
) {
  const excludedPids = collectCurrentProcessAncestorPids(
    processes,
    identity.currentPid ?? process.pid,
  );
  const processPids = new Set(processes.map((item) => item.pid));
  // Bug cause: the macOS Electron main's actual command line is not guaranteed to keep the appArgs identity marker;
  // reload already got the authoritative PID from the main bridge, so it must be allowed as an explicit root, then all descendants are collected recursively.
  const targetPids = new Set([
    ...(identity.rootPids ?? []).filter(
      (pid) => Number.isInteger(pid) && pid > 0 && processPids.has(pid) && !excludedPids.has(pid),
    ),
    ...processes
      .filter(
        (item) =>
          !excludedPids.has(item.pid) && isCurrentE2EProcessCleanupRoot(item.command, identity),
      )
      .map((item) => item.pid),
  ]);

  const processByPid = new Map(processes.map((item) => [item.pid, item]));
  const seedPids = Array.from(targetPids);
  for (const seedPid of seedPids) {
    let current = processByPid.get(seedPid);
    while (current && current.ppid > 1) {
      const parent = processByPid.get(current.ppid);
      if (
        !parent ||
        excludedPids.has(parent.pid) ||
        !isE2EProcessAncestorCandidate(
          parent.command,
          identity.includeChromeDriverAncestors !== false,
        )
      ) {
        break;
      }
      // Bug root cause: macOS converges the Electron main's command line to `Spark E2E`,
      // and ChromeDriver carries no appArgs either; only renderer/utility still keep the current run's
      // profile/HOME. After precisely hitting the descendants, the parent chain must be backfilled in reverse, otherwise only renderers get killed
      // and the markerless main/ChromeDriver survive across workers and keep rebuilding windows.
      targetPids.add(parent.pid);
      current = parent;
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const item of processes) {
      if (!targetPids.has(item.pid) && targetPids.has(item.ppid) && !excludedPids.has(item.pid)) {
        targetPids.add(item.pid);
        changed = true;
      }
    }
  }

  return [...targetPids].sort((left, right) => right - left);
}

function isE2EProcessAncestorCandidate(command: string, includeChromeDriverAncestors: boolean) {
  const normalizedCommand = command.trim().replaceAll("\\", "/").toLowerCase();
  return (
    (includeChromeDriverAncestors &&
      /(?:^|\/)chromedriver(?:\.exe)?(?:\s|$)/u.test(normalizedCommand)) ||
    /(?:^|\/)electron(?:\.exe)?(?:\s|$)/u.test(normalizedCommand) ||
    /(?:^|\/)forge e2e(?:\.exe)?(?:\s|$)/u.test(normalizedCommand)
  );
}

export function isCurrentE2EProcessCleanupRoot(
  command: string,
  identity: E2EProcessCleanupIdentity,
) {
  const normalizedCommand = command.toLowerCase();
  if (normalizedCommand.includes("@wdio/cli") || normalizedCommand.includes("wdio.conf.ts")) {
    return false;
  }

  const runId = identity.runId?.trim();
  if (runId && isCommandMarkerPresent(command, buildE2ERunIdArg(runId))) {
    return true;
  }

  // Bug cause: after main is renamed it loses its launch arguments, and Chromium child processes only keep the
  // profile under the run cache, without HOME; find the parent chain back with the profile path exclusive to the current run, avoiding missing main.
  const chromiumProfileRootDir = identity.chromiumProfileRootDir?.trim();
  if (chromiumProfileRootDir && isCommandPathPresent(command, chromiumProfileRootDir)) {
    return true;
  }

  const homeDir = identity.homeDir.trim();
  if (!homeDir) {
    return false;
  }

  if (buildE2EHomeArgMarkers(homeDir).some((marker) => isCommandMarkerPresent(command, marker))) {
    return true;
  }

  return buildE2EHomePathMarkers(homeDir).some((marker) => isCommandPathPresent(command, marker));
}

function parseWindowsProcessRows(output: string): E2EProcessInfo[] {
  if (!output.trim()) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(output) as unknown;
  } catch {
    return [];
  }

  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") {
      return [];
    }
    const record = row as Record<string, unknown>;
    const pid = Number(record.ProcessId);
    const parentPid = Number(record.ParentProcessId);
    if (!Number.isInteger(pid) || !Number.isInteger(parentPid)) {
      return [];
    }
    return [
      {
        command: typeof record.CommandLine === "string" ? record.CommandLine : "",
        pid,
        ppid: parentPid,
      },
    ];
  });
}

function parsePosixProcessRows(output: string): E2EProcessInfo[] {
  return output
    .split("\n")
    .map((line) => line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/u))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map((match) => ({
      command: match[3] ?? "",
      pid: Number(match[1]),
      ppid: Number(match[2]),
    }))
    .filter((item) => Number.isInteger(item.pid) && Number.isInteger(item.ppid));
}

function runWindowsProcessScan(runCommand: (command: string, args: string[]) => string) {
  const script = [
    "Get-CimInstance Win32_Process |",
    "Select-Object ProcessId,ParentProcessId,CommandLine |",
    "ConvertTo-Json -Compress",
  ].join(" ");
  let latestError: unknown = null;
  for (const powershell of ["powershell.exe", "pwsh"]) {
    try {
      return runCommand(powershell, ["-NoProfile", "-Command", script]);
    } catch (error) {
      latestError = error;
    }
  }
  throw latestError;
}

async function runWindowsProcessScanAsync(
  runCommand: (command: string, args: string[]) => Promise<string>,
) {
  const script = [
    "Get-CimInstance Win32_Process |",
    "Select-Object ProcessId,ParentProcessId,CommandLine |",
    "ConvertTo-Json -Compress",
  ].join(" ");
  let latestError: unknown = null;
  for (const powershell of ["powershell.exe", "pwsh"]) {
    try {
      return await runCommand(powershell, ["-NoProfile", "-Command", script]);
    } catch (error) {
      latestError = error;
    }
  }
  throw latestError;
}

function runProcessScanCommand(command: string, args: string[]) {
  return execFileSync(command, args, {
    encoding: "utf-8",
    maxBuffer: E2E_PROCESS_SCAN_MAX_BUFFER_BYTES,
    windowsHide: true,
  });
}

function runProcessScanCommandAsync(command: string, args: string[]): Promise<string> {
  return new Promise((resolveCommand, rejectCommand) => {
    execFile(
      command,
      args,
      {
        encoding: "utf-8",
        maxBuffer: E2E_PROCESS_SCAN_MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          rejectCommand(error);
          return;
        }
        resolveCommand(stdout);
      },
    );
  });
}

function collectCurrentProcessAncestorPids(processes: E2EProcessInfo[], currentPid: number) {
  const byPid = new Map(processes.map((item) => [item.pid, item]));
  const pids = new Set<number>([currentPid]);
  let current = byPid.get(currentPid);
  while (current && current.ppid > 0 && !pids.has(current.ppid)) {
    pids.add(current.ppid);
    current = byPid.get(current.ppid);
  }
  return pids;
}

function buildE2EHomeArgMarkers(homeDir: string) {
  return buildE2EHomePathMarkers(homeDir).map(createWindowsE2EHomeMarkerArg);
}

function buildE2EHomePathMarkers(homeDir: string) {
  return uniqueStrings([homeDir, homeDir.replaceAll("\\", "/"), homeDir.replaceAll("/", "\\")]);
}

function isCommandMarkerPresent(command: string, marker: string) {
  if (!marker) {
    return false;
  }

  let index = command.indexOf(marker);
  while (index >= 0) {
    if (
      hasCommandBoundary(command[index - 1]) &&
      hasCommandBoundary(command[index + marker.length])
    ) {
      return true;
    }
    index = command.indexOf(marker, index + marker.length);
  }
  return false;
}

function isCommandPathPresent(command: string, marker: string) {
  const normalizedCommand = normalizePathForComparison(command);
  const normalizedMarker = normalizePathForComparison(marker);
  let index = normalizedCommand.indexOf(normalizedMarker);
  while (index >= 0) {
    const before = normalizedCommand[index - 1];
    const after = normalizedCommand[index + normalizedMarker.length];
    // Fix reason: the shared app path cannot serve as identity; HOME must be matched by full path boundary,
    // while still allowing the command line to reference config files under HOME, avoiding current matching current-copy.
    if (isHomeBoundaryBefore(before) && isHomeBoundaryAfter(after)) {
      return true;
    }
    index = normalizedCommand.indexOf(normalizedMarker, index + normalizedMarker.length);
  }
  return false;
}

function normalizePathForComparison(value: string) {
  return value.trim().replaceAll("\\", "/").replace(/\/+$/u, "").toLowerCase();
}

function isHomeBoundaryBefore(char: string | undefined) {
  return char === undefined || /[\s"'=]/u.test(char);
}

function isHomeBoundaryAfter(char: string | undefined) {
  return char === undefined || /[\s/"']/u.test(char);
}

function hasCommandBoundary(char: string | undefined) {
  return char === undefined || !/[A-Za-z0-9._~:/\\-]/u.test(char);
}

function uniqueStrings(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}

/**
 * Waits awaited in the E2E runner (waiting for leftover processes to exit, retrying HOME deletion).
 *
 * Bug root cause: the original implementation (wdio.conf.ts's delay) unref'd the timer. When onComplete force-killed leftover Electron, the process had
 * only this timer left, the event loop was empty, and Node exited 0 mid-wait: no summary written, no exit watchdog installed,
 * and WDIO did not exit with the failure result, so the local Docker runner reported the failed spec as PASS.
 * Fix: awaited timers stay ref'd. The wait itself is bounded (the caller's timeout loop); the fallback exit is still the onComplete watchdog's job.
 */
export function waitE2EDelay(ms: number): Promise<void> {
  return new Promise<void>((resolveDelay) => setTimeout(resolveDelay, Math.max(ms, 0)));
}
