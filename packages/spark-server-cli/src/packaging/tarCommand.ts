import { existsSync } from "node:fs";
import { join } from "node:path";

// Windows: Git Bash may put GNU tar first on PATH - it treats `C:` in archive arguments as a remote host
// and cannot write zip from a .zip suffix, so resolve System32 bsdtar explicitly, failing fast when missing rather than falling back to
// PATH. Non-Windows hosts return the PATH-resolved "tar"; System32 is only a Windows implementation detail.
export function resolveHostTarCommand(): string {
  if (process.platform !== "win32") return "tar";
  const system32Tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  if (!existsSync(system32Tar)) {
    throw new Error(
      `System32 tar.exe missing (${system32Tar}); Windows staging requires the OS-bundled bsdtar`,
    );
  }
  return system32Tar;
}

/** the COPYFILE_DISABLE check must match both the bare `tar` and the System32 tar.exe absolute-path forms. */
export function isTarCommand(command: string): boolean {
  return command === "tar" || command.endsWith("\\tar.exe") || command.endsWith("/tar");
}
