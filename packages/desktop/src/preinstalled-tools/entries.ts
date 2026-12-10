import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  PreinstalledToolEntry,
  PreinstalledToolInstallation,
} from "@spark/shared/preinstalled-tools";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const isWindows = process.platform === "win32";
/** The shim copy that is withdrawn but still running and not yet deletable; spec in docs/preinstalled-tools/windows-entry-shim.md. */
const RETIRED_DIR = ".retired";

/** The run check and the public entry share placeholder resolution - no second set of tool launch arguments is maintained. */
export function expandPreinstalledValue(
  value: string,
  installationDir: string,
  checkTempDir?: string,
): string {
  const values: Record<string, string | undefined> = {
    INSTALL_DIR: installationDir,
    INSTALL_DIR_URL: pathToFileURL(installationDir).href,
    CHECK_TEMP_DIR: checkTempDir,
    CHECK_TEMP_URL: checkTempDir ? pathToFileURL(checkTempDir).href : undefined,
  };
  return value.replace(
    /\$\{(INSTALL_DIR|INSTALL_DIR_URL|CHECK_TEMP_DIR|CHECK_TEMP_URL)\}/g,
    (_match, name: string) => {
      const replacement = values[name];
      if (replacement === undefined) throw new Error(`Entry is missing placeholder context: ${name}`);
      return replacement;
    },
  );
}

/** An entry's executable filename in the bin directory: a shim copy on Windows, an sh script elsewhere. */
export function preinstalledEntryExecutable(name: string): string {
  return isWindows ? `${name}.exe` : name;
}

/** All filenames one entry occupies in the bin directory. */
export function preinstalledEntryFiles(name: string): string[] {
  return isWindows ? [`${name}.exe`, `${name}.shim`] : [name];
}

async function writeAtomically(directory: string, name: string, content: string | Buffer) {
  const temporary = join(directory, `.${name}-${randomUUID()}`);
  try {
    await writeFile(temporary, content, { mode: 0o755 });
    await rename(temporary, join(directory, name));
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Best-effort delete withdrawn shim copies; still-running ones wait for the next entry maintenance, and failure does not affect entry state. */
async function cleanRetiredEntries(binDir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(join(binDir, RETIRED_DIR));
  } catch {
    return;
  }
  await Promise.all(
    names.map((name) => rm(join(binDir, RETIRED_DIR, name), { force: true }).catch(() => {})),
  );
}

/**
 * A running .exe on Windows cannot be deleted or overwritten by rename, but it can be rename-moved away (verified on ticket 13).
 * After the rename, new invocations immediately cannot find the entry; running invocations finish as usual and return the target's exit code.
 */
async function retireExecutable(binDir: string, name: string): Promise<void> {
  const retired = join(binDir, RETIRED_DIR, `${name.replace(/\.exe$/i, "")}-${randomUUID()}.exe`);
  await mkdir(join(binDir, RETIRED_DIR), { recursive: true });
  try {
    await rename(join(binDir, name), retired);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  await rm(retired, { force: true }).catch(() => {});
}

/** Withdraw one bin file; an .exe on Windows is rename-moved away first, other files are deleted directly. */
export async function removePreinstalledEntryFile(binDir: string, name: string): Promise<void> {
  if (isWindows && name === RETIRED_DIR) return cleanRetiredEntries(binDir);
  if (isWindows && /\.exe$/i.test(name)) return retireExecutable(binDir, name);
  await rm(join(binDir, name), { recursive: true, force: true });
}

const sha256 = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

async function writeWindowsEntries(
  binDir: string,
  record: PreinstalledToolInstallation,
  checkTempDir: string | undefined,
  windowsEntryShim: string | undefined,
): Promise<void> {
  if (!windowsEntryShim) throw new Error("The Windows entry shim is missing, cannot write the preinstalled tool entries");
  const shimHash = await sha256(windowsEntryShim);
  const expand = (value: string) =>
    expandPreinstalledValue(value, record.installationDir, checkTempDir);
  for (const entry of record.entries) {
    const config = {
      schemaVersion: 1,
      target: join(record.installationDir, entry.target),
      args: entry.args.map(expand),
      env: entry.env.map((variable) =>
        variable.action === "unset"
          ? { name: variable.name, action: variable.action }
          : { name: variable.name, action: variable.action, value: expand(variable.value) },
      ),
    };
    // Write the config before placing the .exe: the entry becomes visible only when the .exe appears, and when visible the config is always ready.
    await writeAtomically(binDir, `${entry.name}.shim`, JSON.stringify(config));
    const executable = `${entry.name}.exe`;
    const current = await sha256(join(binDir, executable)).catch(() => undefined);
    if (current === shimHash) continue;
    if (current !== undefined) await retireExecutable(binDir, executable);
    const temporary = join(binDir, `.${executable}-${randomUUID()}`);
    try {
      await copyFile(windowsEntryShim, temporary);
      await rename(temporary, join(binDir, executable));
    } finally {
      await rm(temporary, { force: true });
    }
  }
  await cleanRetiredEntries(binDir);
}

/** The entry is only a derived file of the install record; the record is published before writing, and initialization recovers from the record. */
export async function writePreinstalledEntries(
  binDir: string,
  record: PreinstalledToolInstallation,
  options: { checkTempDir?: string; windowsEntryShim?: string } = {},
): Promise<void> {
  await mkdir(binDir, { recursive: true });
  if (isWindows)
    return writeWindowsEntries(binDir, record, options.checkTempDir, options.windowsEntryShim);
  for (const entry of record.entries) {
    const expand = (value: string) =>
      expandPreinstalledValue(value, record.installationDir, options.checkTempDir);
    const arguments_ = [join(record.installationDir, entry.target), ...entry.args.map(expand)];
    const shellEnvironment = entry.env.map((variable) => {
      if (variable.action === "unset") return `unset ${variable.name}`;
      const assign = `export ${variable.name}=${shellQuote(expand(variable.value))}`;
      return variable.action === "set"
        ? assign
        : `if [ "\${${variable.name}+x}" != x ]; then ${assign}; fi`;
    });
    await writeAtomically(
      binDir,
      entry.name,
      `#!/bin/sh\n${shellEnvironment.join("\n")}\nexec ${arguments_.map(shellQuote).join(" ")} "$@"\n`,
    );
  }
}

/** Withdraw only this tool's entry; other tools stay usable. On Windows, move the .exe away first, then delete the config. */
export async function removePreinstalledEntries(
  binDir: string,
  entries: readonly PreinstalledToolEntry[],
): Promise<void> {
  for (const entry of entries)
    for (const name of preinstalledEntryFiles(entry.name))
      await removePreinstalledEntryFile(binDir, name);
  if (isWindows) await cleanRetiredEntries(binDir);
}
