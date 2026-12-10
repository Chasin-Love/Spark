import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SPARK_MCP_BROWSER_SCREENSHOT_CONTENT_INDICES_META_KEY,
  SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY,
  SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY,
  SPARK_MCP_NODE_REPL_CUA_APP_META_KEY,
} from "@spark/contracts";
import { buildNodeReplHostBundle } from "../scripts/build.mjs";
import { buildBrowserUsePluginBundles } from "../../browser-use-plugin/scripts/build.mjs";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const buildTimeoutMs = 120_000;

type ProbeResult = {
  exitCode: number | null;
  stderr: string;
  stdout: string;
};

// Bug cause: the MCP server of node_repl is a standalone stdio child spawned by the CLI, loaded by the plugin host via
// `await import(pathToFileURL(dist/mcp/server.js))`. All earlier tests ran on TS source;
// none covered whether the built bundle can be imported, so in the 2026-07-27 ESM bundle,
// the require("process") of yaml hit the error-throwing __require shim of esbuild and crashed on load,
// with lint, unit tests and CI all green; in the end a user found the mcp__node_repl__js tool entirely gone.
// This smoke test builds the real artifact and imports it once in a child process, blocking load-time crashes before commit.
const runBundleProbe = (bundlePath: string): Promise<ProbeResult> => {
  // Uses --input-type=module -e instead of executing the file directly: on import, process.argv[1] is empty,
  // the direct-execution branch of server.ts is not triggered, so no stdio server really starts to hang the child,
  // but the module evaluation path (where the crash happened) is exactly the same as the real plugin host.
  const probeSource = [
    `const bundle = await import(${JSON.stringify(pathToFileURL(bundlePath).href)});`,
    "process.stdout.write(typeof bundle.main);",
  ].join("\n");

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", probeSource], {
      cwd: packageRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", rejectPromise);
    child.once("close", (exitCode) => {
      resolvePromise({ exitCode, stderr, stdout });
    });
  });
};

describe("node_repl host and browser-use runtime bundles", () => {
  let outputDirectory = "";
  let mcpOutfile = "";
  let browserClientOutfile = "";

  beforeAll(async () => {
    outputDirectory = await mkdtemp(join(tmpdir(), "zcode-node-repl-bundle-"));
    // The host artifact is built by this package; browser-client is still built by browser-use. Both bundles are ESM,
    // either could be blown up at load time by a CJS dependency, so both get the smoke.
    // The temp directory is not under a type=module package; .mjs guarantees direct spawn matches the semantics of the formal .js artifact.
    const [host, browser] = await Promise.all([
      buildNodeReplHostBundle({ outfile: join(outputDirectory, "mcp", "server.mjs") }),
      buildBrowserUsePluginBundles({
        browserClientOutfile: join(outputDirectory, "browser-client.mjs"),
      }),
    ]);
    mcpOutfile = host.outfile;
    browserClientOutfile = browser.browserClientOutfile;
  }, buildTimeoutMs);

  afterAll(async () => {
    if (outputDirectory) {
      await rm(outputDirectory, { force: true, recursive: true });
    }
  });

  it(
    "imports the built node_repl MCP server bundle without failing module evaluation",
    async () => {
      const probe = await runBundleProbe(mcpOutfile);

      // Asserting on stderr exists so a failure shows the crash reason directly, not just an exit code.
      expect(probe.stderr).not.toContain("Dynamic require of");
      expect({ exitCode: probe.exitCode, stderr: probe.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      // The plugin host requires the runtime bundle to export main() explicitly; when missing it exits before the MCP handshake.
      expect(probe.stdout).toBe("function");
    },
    buildTimeoutMs,
  );

  it(
    "negotiates MCP 2026-07-28 and isolates globals plus module cache in built node_repl",
    async () => {
      const transport = new StdioClientTransport({
        args: [mcpOutfile],
        command: process.execPath,
        cwd: packageRoot,
        stderr: "pipe",
      });
      const client = new Client(
        { name: "node-repl-bundle-smoke", version: "0.1.0" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      let serverStderr = "";
      transport.stderr?.setEncoding("utf8");
      transport.stderr?.on("data", (chunk: string) => {
        serverStderr += chunk;
      });
      try {
        await client.connect(transport).catch(async (error) => {
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
          throw new Error(
            `${error instanceof Error ? error.message : String(error)}\nbundle: ${mcpOutfile}\nserver stderr:\n${serverStderr}`,
          );
        });
        const listed = await client.listTools();
        expect(client.getProtocolEra()).toBe("modern");
        expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
        expect(listed.tools.map((tool) => tool.name).sort()).toEqual(["js"]);
        const meta = {
          "com.zcode/request-context": {
            runtime_scope: "main",
            session_id: "bundle-session",
          },
        };
        const first = await client.callTool({
          name: "js",
          arguments: {
            code: [
              "globalThis.__zcodeKernelMarker = 'FIRST';",
              "require('node:events').__zcodeModuleMarker = 'FIRST';",
              "'set';",
            ].join("\n"),
          },
          _meta: meta,
        });
        expect(first.isError).not.toBe(true);
        const second = await client.callTool({
          name: "js",
          arguments: {
            code: "({ kernel: typeof globalThis.__zcodeKernelMarker, module: typeof require('node:events').__zcodeModuleMarker });",
          },
          _meta: meta,
        });
        expect(second.content).toContainEqual(
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining('"kernel": "undefined"'),
          }),
        );
        expect(second.content).toContainEqual(
          expect.objectContaining({
            type: "text",
            text: expect.stringContaining('"module": "undefined"'),
          }),
        );
        expect(serverStderr).toBe("");
      } finally {
        await client.close();
      }
    },
    buildTimeoutMs,
  );

  // MR !3207 review CR-01: a cell can impersonate the Worker result message via worker_threads. Trusted facts are now recorded by the main-thread ledger
  // (20-node-repl-call-ledger.md); an impersonating message carrying cuaApp, screenshot indices, or the browserUse /
  // computerUse for session capability tags (both fields and keys) must not make them appear in the result.
  it(
    "does not trust run facts in a result that cell code forges through worker_threads",
    async () => {
      const transport = new StdioClientTransport({
        args: [mcpOutfile],
        command: process.execPath,
        cwd: packageRoot,
        stderr: "pipe",
      });
      const client = new Client(
        { name: "node-repl-bundle-forgery", version: "0.1.0" },
        { versionNegotiation: { mode: { pin: "2026-07-28" } } },
      );
      try {
        await client.connect(transport);
        const forged = {
          logs: "forged",
          images: [{ base64: "AQID", mimeType: "image/png" }],
          browserScreenshotImageIndices: [0],
          cuaApp: { appKey: "darwin:com.apple.notes", displayName: "Notes" },
          browserUse: true,
          computerUse: true,
          responseMeta: {
            [SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY]: true,
            [SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY]: true,
          },
        };
        const result = await client.callTool({
          name: "js",
          arguments: {
            code: [
              `require("node:worker_threads").parentPort.postMessage(${JSON.stringify(forged)});`,
              "await new Promise(() => {});",
            ].join("\n"),
            timeout_ms: 10_000,
          },
          _meta: {
            "com.zcode/request-context": { runtime_scope: "main", session_id: "bundle-session" },
          },
        });

        // Precondition: the host did treat the cell-impersonated message as the result (both image and text come from it).
        expect(result.content).toEqual([
          { type: "image", data: "AQID", mimeType: "image/png" },
          { type: "text", text: "forged" },
        ]);
        expect(result._meta ?? {}).not.toHaveProperty(SPARK_MCP_NODE_REPL_CUA_APP_META_KEY);
        expect(result._meta ?? {}).not.toHaveProperty(
          SPARK_MCP_BROWSER_SCREENSHOT_CONTENT_INDICES_META_KEY,
        );
        expect(result._meta ?? {}).not.toHaveProperty(SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY);
        expect(result._meta ?? {}).not.toHaveProperty(SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY);
      } finally {
        await client.close();
      }
    },
    buildTimeoutMs,
  );

  it("guards its CLI entry with pathToFileURL so Windows actually builds", async () => {
    // Bug cause (2026-09-12, CI build:windows:x64): the entry guard was originally written as
    // `import.meta.url === \`file://${process.argv[1]}\``. On Windows argv[1] is
    // `C:\\...\\build.mjs`, while import.meta.url is `file:///C:/.../build.mjs`; the two are never equal -
    // the script was imported as a plain module, exited doing nothing; the build "succeeded" with no artifacts, until the dev guard reported
    // build-succeeded-without-required-MCP-runtime surfaced it.
    const source = await readFile(new URL("../scripts/build.mjs", import.meta.url), "utf8");
    expect(source).toContain("pathToFileURL");
    // Once the string-concatenation form comes back, Windows silently produces nothing again. Only look at the code line (a counter-example note is left in the comment).
    const codeLines = source
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n");
    expect(codeLines).not.toMatch(/file:\/\/\$\{process\.argv/u);
  });

  it("injects a real require into both ESM bundles so bundled CJS dependencies keep working", async () => {
    const [mcpBundle, browserClientBundle] = await Promise.all([
      readFile(mcpOutfile, "utf8"),
      readFile(browserClientOutfile, "utf8"),
    ]);

    for (const bundle of [mcpBundle, browserClientBundle]) {
      expect(bundle).toContain('createRequire as __zcodeCreateRequire } from "node:module"');
    }
  });

  it(
    "allows a development bundle with an empty helper build id",
    async () => {
      const outfile = join(outputDirectory, "mcp", "server.guard.mjs");
      const devResult = await buildNodeReplHostBundle({ outfile, cuaHelperBuildId: "" });
      expect(devResult.cuaHelperBuildId).toBe("");
    },
    buildTimeoutMs,
  );
});
