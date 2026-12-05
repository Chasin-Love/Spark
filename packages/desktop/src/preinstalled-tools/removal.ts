import { execFile } from "node:child_process";
import { lstat, readFile, readdir, readlink, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
// External probes have an execution budget; a timeout means only "cannot decide", never grounds to allow deletion.
const PROCESS_PROBE_TIMEOUT_MS = 10_000;

export class PreinstalledToolsInUse extends Error {
  constructor(message = "The managed resource is still in use, or it cannot be confirmed to be idle", options?: ErrorOptions) {
    super(message, options);
  }
}

interface WindowsProcesses {
  paths: string[];
  /** The process name when the path is unreadable, already lowercased. */
  pathlessNames: string[];
}

function isWithin(root: string, target: string): boolean {
  const normalized = process.platform === "win32" ? target.toLowerCase() : target;
  const base = process.platform === "win32" ? root.toLowerCase() : root;
  const rest = relative(base, normalized);
  return !isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`);
}

/**
 * Root cause: the old probe judged every this-user process with an unreadable path as "unconfirmable". ctfmon and such are resident, and unprivileged paths are unreadable,
 * so on Windows a tool could never be deleted; checking owners one by one takes about 16 seconds, past the probe budget. Here owners are no longer checked,
 * and processes with unreadable paths are compared by process name instead (see assertDirectoriesIdle).
 */
async function windowsProcesses(): Promise<WindowsProcesses> {
  const script = `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $rows=@(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ pid=[int]$_.ProcessId; path=$_.ExecutablePath; name=$_.Name } }); ConvertTo-Json -InputObject $rows -Compress`;
  const { stdout } = await exec(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout: PROCESS_PROBE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
  );
  const value: unknown = JSON.parse(stdout.trim());
  if (!Array.isArray(value) || value.length === 0) throw new Error("Cannot read the Windows process table");
  const pids = new Set<number>();
  const paths: string[] = [];
  const pathlessNames: string[] = [];
  for (const item of value) {
    if (
      !item ||
      typeof item !== "object" ||
      !("pid" in item) ||
      typeof item.pid !== "number" ||
      !("name" in item) ||
      typeof item.name !== "string"
    )
      throw new Error("The Windows process record is invalid");
    pids.add(item.pid);
    if ("path" in item && typeof item.path === "string" && item.path) paths.push(item.path);
    else pathlessNames.push(item.name.toLowerCase());
  }
  if (!pids.has(process.pid)) throw new Error("The process table does not contain the current preinstalled process");
  return { paths, pathlessNames };
}

/** With the path unreadable only the process name remains: sharing a name with a file in the directory means occupancy cannot be ruled out - rather refuse deletion. */
async function assertNoPathlessProcessNamedLike(root: string, names: string[]): Promise<void> {
  const running = new Set(names);
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true }))
    if (!entry.isDirectory() && running.has(entry.name.toLowerCase()))
      throw new PreinstalledToolsInUse();
}

async function assertMacDirectoryIdle(directory: string): Promise<void> {
  // ps's comm may be only the basename; lsof matches real program/library mappings, and the txt filter avoids ordinary reads blocking deletion.
  // lsof exits 1 on no match; a p field means occupancy, and exit=1 must not mistake an in-use program for idle.
  let stdout = "";
  let stderr = "";
  try {
    ({ stdout, stderr } = await exec(
      "/usr/sbin/lsof",
      ["-n", "-P", "-a", "-u", String(process.getuid!()), "-d", "txt", "+D", directory, "-F0pf"],
      { timeout: PROCESS_PROBE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
    ));
  } catch (error) {
    const result = error as { code?: unknown; stdout?: string; stderr?: string };
    stdout = result.stdout ?? "";
    stderr = result.stderr ?? "";
    if (result.code !== 1) throw error;
  }
  if (stdout.split("\0").some((field) => /^\n?p\d+$/.test(field)))
    throw new PreinstalledToolsInUse();
  if (stderr.trim() || stdout.trim()) throw new Error("Cannot confirm which processes use the managed folder");
}

async function linuxProcessProgram(pid: string): Promise<string | undefined> {
  try {
    return await readlink(join("/proc", pid, "exe"));
  } catch (error) {
    // Root cause: non-dumpable processes like ssh-agent get EACCES on exe reads even when owned by this user.
    // The old implementation treated it as "unconfirmable", so with any such process on the machine, deletion and old-version reclamation were refused forever.
    // The entry execs the target by absolute path, so a resource program's argv[0] must be inside the version directory; such processes' cmdline is still readable.
    if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
    const argv0 = (await readFile(join("/proc", pid, "cmdline"), "utf8")).split("\0")[0] ?? "";
    if (!isAbsolute(argv0)) return undefined;
    // argv[0] is how it was written at invocation and may pass through the data root's symlinks; compare by real path, same as exe.
    return await realpath(argv0).catch(() => argv0);
  }
}

async function assertDirectoriesIdle(
  directories: string[],
  windows?: WindowsProcesses,
): Promise<void> {
  const roots = await Promise.all(directories.map((directory) => realpath(directory)));
  if (process.platform === "darwin") {
    for (const directory of roots) await assertMacDirectoryIdle(directory);
    return;
  }
  if (process.platform === "win32") {
    for (const path of windows!.paths)
      if (roots.some((root) => isWithin(root, path))) throw new PreinstalledToolsInUse();
    for (const root of roots) await assertNoPathlessProcessNamedLike(root, windows!.pathlessNames);
    return;
  }
  if (process.platform !== "linux") throw new Error("This system has no process usage probe");
  const uid = process.getuid!();
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const status = await readFile(join("/proc", name, "status"), "utf8");
      if (Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]) !== uid) continue;
      const executable = await linuxProcessProgram(name);
      if (executable && roots.some((root) => isWithin(root, executable)))
        throw new PreinstalledToolsInUse();
    } catch (error) {
      // Kernel threads have no exe, and exited processes disappear; other failures must not be read as no occupancy.
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" &&
        (error as NodeJS.ErrnoException).code !== "ESRCH"
      )
        throw error;
    }
  }
}

/** Unconfirmable occupancy counts as in use; serial attribution is guaranteed by the tool owner, and no disk lock is created. */
export async function assertPreinstalledDirectoriesIdle(directories: string[]): Promise<void> {
  const present: string[] = [];
  for (const directory of directories) {
    try {
      await lstat(directory);
      present.push(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (present.length === 0) return;
  try {
    await assertDirectoriesIdle(
      present,
      process.platform === "win32" ? await windowsProcesses() : undefined,
    );
  } catch (error) {
    if (error instanceof PreinstalledToolsInUse) throw error;
    throw new PreinstalledToolsInUse("The process usage check did not finish", { cause: error });
  }
}
export async function guardedRemoveDirectories(directories: string[]): Promise<void> {
  await assertPreinstalledDirectoriesIdle(directories);
  for (const directory of directories) await removePreinstalledDirectory(directory);
}

/**
 * Root cause: right after a process exits on Windows, handle release lags by under 100 milliseconds (measured), and an immediate delete reports EPERM.
 * The system has no "handles released" notification to wait on, so use rm's built-in retry, which acts only on errors like EPERM and EBUSY.
 */
export async function removePreinstalledDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
