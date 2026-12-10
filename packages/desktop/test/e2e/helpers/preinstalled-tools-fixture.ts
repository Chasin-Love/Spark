import { execFile } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { create as createTar } from "tar";
import { preinstalledToolsCatalogSchema } from "@spark/shared/preinstalled-tools";

const isWindows = process.platform === "win32";

/** Ordinary E2E explicitly keeps the tool card but removes resources, avoiding big-package downloads from the formal CDN at startup. */
export async function writeEmptyPreinstalledToolsCatalog(directory: string): Promise<string> {
  const catalog = preinstalledToolsCatalogSchema.parse(
    JSON.parse(
      await readFile(
        new URL("../../../src/preinstalled-tools/catalog.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  await mkdir(directory, { recursive: true });
  const path = join(directory, "empty-catalog.json");
  await writeFile(
    path,
    JSON.stringify(
      catalog.map(({ toolId, displayName }) => ({ toolId, displayName, resources: [] })),
    ),
  );
  return path;
}

/** The fixture program body's relative path inside the resources; Windows has no sh, so a Node script carries the same assertions and output. */
export const PREINSTALLED_FIXTURE_PROGRAM = isWindows ? "bin/office.mjs" : "bin/office";

/** The entry target varies by platform: on POSIX a symlink to the program body, on Windows a one-line .cmd. */
export function preinstalledFixtureTarget(toolId: string): string {
  const command = toolId === "libreoffice" ? "soffice" : toolId;
  return isWindows ? `bin/${command}.cmd` : `bin/${command}`;
}

/** The Windows entry target: %~dp0 locates the script, %~f0 reports its own path; the file content carries no install directory. */
export function preinstalledFixtureWindowsLauncher(): string {
  return `@"${process.execPath}" "%~dp0office.mjs" "%~f0" %*\r\n`;
}

/** The Windows fixture program: the same assertion order, exit codes and output streams as the POSIX sh script. */
export function preinstalledFixtureWindowsProgram(
  runtimeCheckUrl: string,
  options: { assertEntryContract?: boolean; failAfterCheck?: boolean; outputToStderr?: boolean },
): string {
  return `import { stat } from "node:fs/promises";
const [self, ...args] = process.argv.slice(2);
${
  options.assertEntryContract
    ? `if (args[0] !== \`--install=\${process.env.FIXTURE_INSTALL_DIR}\`) process.exit(2);
if (args[1]?.startsWith("--temp=")) {
  const temporary = await stat(args[1].slice("--temp=".length)).catch(() => null);
  if (!temporary?.isDirectory()) process.exit(3);
}
if (process.env.FIXTURE_DEFAULT !== "fixture-default") process.exit(4);
`
    : ""
}if (args.includes("--fixture-location")) {
  console.log(self);
  process.exit(0);
}
const response = await fetch(${JSON.stringify(runtimeCheckUrl)});
if (!response.ok) process.exit(22);
process.${options.outputToStderr ? "stderr" : "stdout"}.write(await response.text());
${options.failAfterCheck ? "process.exitCode = 1;\n" : ""}`;
}

/** The executable of the public entry: a shim copy <name>.exe on Windows, an sh script on other platforms. */
export function preinstalledEntryPath(binDir: string, name: string): string {
  return join(binDir, isWindows ? `${name}.exe` : name);
}

/**
 * The target, arguments and environment values the entry points to, used to assert which version the entry points at.
 * On Windows the shim config is read and JSON-decoded, so escaped backslashes in the path do not defeat the assertion.
 */
export async function readPreinstalledEntryDefinition(
  binDir: string,
  name: string,
): Promise<string> {
  if (!isWindows) return readFile(join(binDir, name), "utf8");
  const config = JSON.parse(await readFile(join(binDir, `${name}.shim`), "utf8")) as {
    target: string;
    args: string[];
    env: { value?: string }[];
  };
  return [config.target, ...config.args, ...config.env.map((item) => item.value ?? "")].join("\n");
}

/** Call the public entry from the test process; on Windows the shim is an ordinary executable, run directly like on POSIX. */
export async function executePreinstalledEntry(
  binDir: string,
  name: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string }> {
  return promisify(execFile)(preinstalledEntryPath(binDir, name), [...args], {
    windowsHide: true,
  });
}

const lockedDirectoryModes = new Map<string, number>();

/**
 * Make a directory readable but not writable, producing a real write failure. Windows chmod cannot restrict directory writes,
 * so a deny entry (create, write, delete children) is added for the current user, and unlocking only removes the deny entries.
 */
export async function lockPreinstalledDirectory(directory: string): Promise<void> {
  if (!isWindows) {
    lockedDirectoryModes.set(directory, (await stat(directory)).mode);
    await chmod(directory, 0o500);
    return;
  }
  await promisify(execFile)(
    "icacls",
    [directory, "/deny", `${process.env.USERNAME}:(OI)(CI)(WD,AD,DC,DE)`],
    { windowsHide: true },
  );
}

export async function unlockPreinstalledDirectory(directory: string): Promise<void> {
  if (!isWindows) {
    await chmod(directory, lockedDirectoryModes.get(directory)!);
    return;
  }
  await promisify(execFile)("icacls", [directory, "/remove:d", process.env.USERNAME!], {
    windowsHide: true,
  });
}

/** The pinned release point is unrelated to resource versions; the test does not reverse-derive the current target from published records. */
export async function preinstalledFixtureRecordPath(
  releaseRoot: string,
  toolId = "libreoffice",
): Promise<string> {
  return join(releaseRoot, "tools", toolId, "installation.json");
}

/** Each tool has its own HTTP barrier; the test releases explicitly rather than guessing serial order by delays. */
export async function startPreinstalledToolsFixture(
  artifactDirectory: string,
  toolIds = ["libreoffice"],
) {
  await mkdir(artifactDirectory, { recursive: true });
  const directory = await mkdtemp(join(artifactDirectory, "session-"));
  const tools = new Map(
    toolIds.map((toolId) => [
      toolId,
      {
        bytes: Buffer.alloc(0),
        pending: new Set<ServerResponse>(),
        downloads: new Map<number, ServerResponse>(),
        checking: new Set<ServerResponse>(),
        requests: 0,
        runtimeChecks: 0,
        lateWrites: 0,
        released: false,
        checkReleased: false,
      },
    ]),
  );
  const events: Array<{ path: string | undefined; toolId?: string; at: string }> = [];
  const snapshot = () => {
    const states = [...tools].map(
      ([toolId, tool]) =>
        [
          toolId,
          {
            requests: tool.requests,
            pending: tool.pending.size,
            runtimeChecks: tool.runtimeChecks,
            lateWrites: tool.lateWrites,
          },
        ] as const,
    );
    return {
      requests: states.reduce((sum, [, tool]) => sum + tool.requests, 0),
      pending: states.reduce((sum, [, tool]) => sum + tool.pending, 0),
      runtimeChecks: states.reduce((sum, [, tool]) => sum + tool.runtimeChecks, 0),
      lateWrites: states.reduce((sum, [, tool]) => sum + tool.lateWrites, 0),
      tools: Object.fromEntries(states),
    };
  };
  const server = createServer((req, res) => {
    const segments = (req.url ?? "").split("/").filter(Boolean);
    const toolId = tools.has(segments[0] ?? "") ? segments.shift()! : "libreoffice";
    const path = `/${segments.join("/")}`;
    const tool = tools.get(toolId);
    events.push({ path: req.url, toolId, at: new Date().toISOString() });
    if (path === "/status") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(snapshot()));
      return;
    }
    if (!tool) {
      res.writeHead(404).end();
      return;
    }
    const output = toolId === "libreoffice" ? "LibreOffice 26.8.1\n" : `${toolId} fixture\n`;
    if (path === "/archive") {
      tool.requests += 1;
      tool.downloads.set(tool.requests, res);
      res.writeHead(200, { "content-length": tool.bytes.length });
      if (tool.released) res.end(tool.bytes);
      else {
        res.write(tool.bytes.subarray(0, Math.floor(tool.bytes.length / 2)));
        tool.pending.add(res);
        res.once("close", () => tool.pending.delete(res));
      }
    } else if (path.startsWith("/release-request/") || path.startsWith("/break-request/")) {
      const response = tool.downloads.get(Number(segments.at(-1)));
      if (!response) {
        res.writeHead(404).end();
        return;
      }
      if (path.startsWith("/break-request/")) response.destroy();
      else {
        if (response.destroyed) tool.lateWrites += 1;
        response.end(tool.bytes.subarray(Math.floor(tool.bytes.length / 2)));
      }
      tool.pending.delete(response);
      res.end("settled-one");
    } else if (path === "/release") {
      tool.released = true;
      for (const response of tool.pending)
        response.end(tool.bytes.subarray(Math.floor(tool.bytes.length / 2)));
      tool.pending.clear();
      res.end("released");
    } else if (path === "/runtime-check") {
      tool.runtimeChecks += 1;
      if (tool.checkReleased) res.end(output);
      else {
        tool.checking.add(res);
        res.once("close", () => tool.checking.delete(res));
      }
    } else if (path === "/finish-check") {
      tool.checkReleased = true;
      for (const response of tool.checking) response.end(output);
      tool.checking.clear();
      res.end("checked");
    } else if (path === "/hold-check") {
      tool.checkReleased = false;
      res.end("holding-check");
    } else if (path === "/hold") {
      tool.released = false;
      res.end("holding");
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture address missing");
  const url = `http://127.0.0.1:${address.port}`;
  const catalog = [];
  for (const [toolId, tool] of tools) {
    const payload = join(directory, toolId, "payload");
    await mkdir(join(payload, "bin"), { recursive: true });
    const target = preinstalledFixtureTarget(toolId);
    if (isWindows) {
      await writeFile(
        join(payload, PREINSTALLED_FIXTURE_PROGRAM),
        preinstalledFixtureWindowsProgram(`${url}/${toolId}/runtime-check`, {
          assertEntryContract: toolId === "qpdf",
          outputToStderr: toolId === "qpdf",
        }),
      );
      await writeFile(join(payload, target), preinstalledFixtureWindowsLauncher());
    } else {
      const assertions =
        toolId === "qpdf"
          ? 'test "$1" = "--install=$FIXTURE_INSTALL_DIR" || exit 2\ncase "$2" in --temp=*) [ -d "${2#--temp=}" ] || exit 3;; esac\ntest "$FIXTURE_DEFAULT" = "fixture-default" || exit 4\n'
          : "";
      await writeFile(
        join(payload, PREINSTALLED_FIXTURE_PROGRAM),
        `#!/bin/sh\n${assertions}for argument in "$@"; do\n  if [ "$argument" = "--fixture-location" ]; then printf '%s\\n' "$0"; exit 0; fi\ndone\nexec /usr/bin/curl --silent --show-error --fail --noproxy '*' '${url}/${toolId}/runtime-check'${toolId === "qpdf" ? " >&2" : ""}\n`,
        { mode: 0o755 },
      );
      await symlink("office", join(payload, target));
    }
    const archive = join(directory, toolId, "fixture.tar.gz");
    await createTar({ gzip: true, portable: true, cwd: payload, file: archive }, ["bin"]);
    tool.bytes = await readFile(archive);
    const entryName = toolId === "libreoffice" ? "spark-soffice" : toolId;
    catalog.push({
      toolId,
      displayName: toolId === "libreoffice" ? "LibreOffice" : toolId,
      resources: [
        {
          toolId,
          resourceId: `fixture-${toolId}-26.8.1-${process.platform}-${process.arch}`,
          version: "26.8.1",
          platforms: [{ platform: process.platform, arch: process.arch }],
          binaryArch: process.arch,
          archive: {
            format: "tar.gz",
            sizeBytes: tool.bytes.length,
            sha256: createHash("sha256").update(tool.bytes).digest("hex"),
            path: `${toolId}/archive`,
          },
          installedSizeBytes: 8192,
          requiredFiles: [target, PREINSTALLED_FIXTURE_PROGRAM],
          entries: [
            {
              name: entryName,
              target,
              args: toolId === "qpdf" ? ["--install=${INSTALL_DIR}"] : [],
              env:
                toolId === "qpdf"
                  ? [
                      { name: "FIXTURE_INSTALL_DIR", action: "set", value: "${INSTALL_DIR}" },
                      { name: "FIXTURE_DEFAULT", action: "default", value: "fixture-default" },
                      { name: "FIXTURE_UNUSED", action: "unset" },
                    ]
                  : [],
            },
          ],
          runtimeChecks: Array.from({ length: toolId === "qpdf" ? 2 : 1 }, () => ({
            entry: entryName,
            args: toolId === "qpdf" ? ["--temp=${CHECK_TEMP_DIR}"] : ["--version"],
            expectedOutput: toolId === "libreoffice" ? "LibreOffice 26.8.1" : `${toolId} fixture`,
            timeoutMs: 60000,
          })),
        },
      ],
    });
  }
  const catalogPath = join(directory, "catalog.json");
  await writeFile(catalogPath, JSON.stringify(catalog));
  return {
    url,
    // The App joins the catalog's archive.path only by this base, the same assembly rule as the formal CDN.
    cdnBaseUrl: url,
    catalogPath,
    stop: async () => {
      await writeFile(
        join(directory, "http-events.json"),
        JSON.stringify({ events, ...snapshot() }, null, 2),
      );
      for (const tool of tools.values())
        for (const response of [...tool.pending, ...tool.checking]) response.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
