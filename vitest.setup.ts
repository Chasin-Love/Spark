import { afterEach, vi } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";

process.env.GIT_CONFIG_COUNT = "2";

// Bugfix: Git Bash injects /usr/bin (GNU tar 1.35) at the very front of PATH, and a subprocess spawning "tar"
// resolves to GNU tar, which treats `C:` in archive arguments as a remote host ("Cannot connect to C"),
// so zcode-server-cli packaging/publishing and native-search archive tests fail wholesale on Windows dev machines.
// In a real Windows user PATH System32 is already early and the product environment always uses bsdtar; the same order is restored here.
if (process.platform === "win32") {
  const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  if (existsSync(join(system32, "tar.exe"))) {
    const entries = (process.env.PATH ?? "").split(";");
    const rest = entries.filter((entry) => entry.toLowerCase() !== system32.toLowerCase());
    process.env.PATH = [system32, ...rest].join(";");
  }
}
process.env.GIT_CONFIG_KEY_0 = "core.autocrlf";
process.env.GIT_CONFIG_VALUE_0 = "false";
process.env.GIT_CONFIG_KEY_1 = "core.eol";
process.env.GIT_CONFIG_VALUE_1 = "lf";
process.env.SPARK_TEST_RELEASE_TARGET = process.env.SPARK_TEST_RELEASE_TARGET ?? "darwin";
process.env.SPARK_TEST_RELEASE_ARCH = process.env.SPARK_TEST_RELEASE_ARCH ?? "aarch64";
process.env.SPARK_TEST_CLIENT_CONFIG_PLATFORM = process.env.SPARK_TEST_CLIENT_CONFIG_PLATFORM ?? "darwin-aarch64";
// Bugfix: the desktop injects a custom dataBaseDir into host/git subprocesses through an environment variable.
// Many services-layer unit tests isolate temp directories only by overriding HOME; if that variable is kept, path resolution would keep hitting the real dataBaseDir first,
// causing "passes when run locally in a terminal, but when git push inside the app triggers pre-push, many cases wrongly write to the same directory".
// Here it is cleaned uniformly at the test entry, so unit tests by default are controlled only by their own explicitly set HOME / setDataBaseDir.
delete process.env.SPARK_DATA_BASE_DIR;

afterEach(() => {
  delete process.env.SPARK_DATA_BASE_DIR;
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();

  return {
    ...actual,
    homedir: () => {
      const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
      return envHome && envHome.length > 0 ? envHome : actual.homedir();
    },
  };
});
