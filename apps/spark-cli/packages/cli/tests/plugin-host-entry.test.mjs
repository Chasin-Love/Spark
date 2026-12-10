import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { build } from "esbuild";
import {
  createZodDedupePlugin,
  readZodBuildVersion,
  resolveBuildAliases,
  resolveBuildExternal,
} from "../scripts/build.mjs";

const execFileAsync = promisify(execFile);
const cliRoot = resolve(import.meta.dirname, "..");
const forbiddenEvaluation = "AGENT_ENTRY_EVALUATED";
const processTimeoutMs = 10_000;

for (const minify of [false, true]) {
  test(`plugin host avoids Agent initialization in ${minify ? "desktop" : "Node"} bundles`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "forge-plugin-entry-"));
    const outfile = join(directory, "spark.cjs");
    const serverPath = join(directory, "server.mjs");
    const blockedModules = new Set([
      resolve(cliRoot, "src/run.ts"),
      resolve(cliRoot, "src/provider-runtime-env.ts"),
      resolve(cliRoot, "../core/dist/runtime.js"),
      resolve(cliRoot, "../contracts/dist/index.js"),
      resolve(cliRoot, "../../../../packages/shared/src/index.ts"),
    ]);

    try {
      await writeFile(
        serverPath,
        `const socketVisibleAtImport = process.env.SPARK_CUA_PERMISSION_BROKER_SOCKET !== undefined;
const processTitleAtImport = process.title;
export async function main() {
  process.stdout.write(JSON.stringify({
    processTitleAtImport,
    processTitle: process.title,
    args: process.argv.slice(2),
    nodeEnvRemoved: process.env.NODE_ENV === undefined,
    socketVisibleAtImport,
    socketVisibleAtMain: process.env.SPARK_CUA_PERMISSION_BROKER_SOCKET !== undefined,
    tokenVisibleAtMain: process.env.SPARK_CUA_PERMISSION_BROKER_TOKEN !== undefined,
  }));
}`,
      );
      await build({
        alias: resolveBuildAliases(),
        bundle: true,
        entryPoints: [join(cliRoot, "src/main.ts")],
        external: resolveBuildExternal(),
        format: "cjs",
        keepNames: minify,
        minify,
        metafile: true,
        outfile,
        platform: "node",
        target: "node22",
        plugins: [
          createZodDedupePlugin({ expectedV4Version: await readZodBuildVersion() }),
          {
            name: "reject-agent-initialization",
            setup(builder) {
              builder.onLoad({ filter: /\.[jt]s$/ }, async ({ path }) => {
                if (!blockedModules.has(path)) return undefined;
                // The regression must block module evaluation, not just look at package size; the build still keeps the code a normal CLI needs.
                return {
                  contents: `throw new Error(${JSON.stringify(forbiddenEvaluation)});\n${await readFile(path, "utf8")}`,
                  loader: path.endsWith(".ts") ? "ts" : "js",
                };
              });
            },
          },
        ],
      });

      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        [outfile, "__forge-plugin-host", serverPath, "--prompt", "plugin argument"],
        {
          env: { ...process.env, NODE_ENV: "untrusted", SPARK_PLUGIN_ID: "" },
          timeout: processTimeoutMs,
        },
      );
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), {
        processTitleAtImport: "spark-mcp",
        processTitle: "spark-mcp",
        args: ["--prompt", "plugin argument"],
        nodeEnvRemoved: true,
        socketVisibleAtImport: false,
        socketVisibleAtMain: false,
        tokenVisibleAtMain: false,
      });

      for (const [pluginId, expectedTitle] of [
        ["documents@spark-plugins-official", "spark-mcp-documents"],
        [" Forge-Site@example-marketplace ", "spark-mcp-forge-site"],
        ["invalid/name@example-marketplace", "spark-mcp"],
      ]) {
        const named = await execFileAsync(
          process.execPath,
          [outfile, "__forge-plugin-host", serverPath],
          {
            env: { ...process.env, SPARK_PLUGIN_ID: pluginId },
            timeout: processTimeoutMs,
          },
        );
        assert.equal(named.stderr, "");
        const payload = JSON.parse(named.stdout);
        assert.equal(payload.processTitleAtImport, expectedTitle);
        assert.equal(payload.processTitle, expectedTitle);
      }

      const brokerSocket = join(directory, "broker.sock");
      const authorizedEnv = {
        ...process.env,
        NODE_ENV: "untrusted",
        SPARK_PLUGIN_ID: "computer-use@spark-plugins-official",
        SPARK_CUA_PERMISSION_BROKER_SOCKET: brokerSocket,
        SPARK_CUA_PERMISSION_BROKER_TOKEN: "test-scoped-token",
        SPARK_CUA_PLUGIN_AUTHORITY: "test-official-authority",
        // The broker moved to identity mode (the Helper arbitrates connections by peer code signature); the credential set is down to socket +
        // pluginAuthority; captured credentials may only start the shared node_repl host, declared by this marker.
        SPARK_CUA_NODE_REPL_HOST: "1",
      };
      const authorized = await execFileAsync(
        process.execPath,
        [outfile, "__forge-plugin-host", serverPath, "--permission-broker-socket", brokerSocket],
        { env: authorizedEnv, timeout: processTimeoutMs },
      );
      assert.equal(authorized.stderr, "");
      assert.deepEqual(JSON.parse(authorized.stdout), {
        processTitleAtImport: "spark-mcp-computer-use",
        processTitle: "spark-mcp-computer-use",
        args: ["--permission-broker-socket", brokerSocket],
        nodeEnvRemoved: true,
        // The socket is taken into the capture by sanitize, unreadable during plugin module evaluation; only the plugin host
        // restores it to env after confirming a trusted node_repl host, for the broker bridge to read.
        socketVisibleAtImport: false,
        socketVisibleAtMain: true,
        // The token has been deleted from the credential set; the host no longer restores it.
        tokenVisibleAtMain: false,
      });

      // A non-node_repl host must be rejected before plugin import, not bypassing product authentication via early entry splitting.
      // The old contract compared the socket value on argv; identity mode changed it to requiring the host marker; the interception-timing requirement is unchanged.
      await writeFile(serverPath, 'throw new Error("UNAUTHORIZED_PLUGIN_IMPORTED");');
      const { SPARK_CUA_NODE_REPL_HOST: _hostMarker, ...unauthorizedEnv } = authorizedEnv;
      await assert.rejects(
        execFileAsync(
          process.execPath,
          [outfile, "__forge-plugin-host", serverPath, "--permission-broker-socket", brokerSocket],
          { env: unauthorizedEnv, timeout: processTimeoutMs },
        ),
        (error) =>
          error.stdout === "" &&
          error.stderr.includes("Captured Spark CUA broker credentials may only launch") &&
          !error.stderr.includes("UNAUTHORIZED_PLUGIN_IMPORTED"),
      );

      // Proves the probe actually works: normal commands still enter the business branch, triggering the injected evaluation error.
      await assert.rejects(
        execFileAsync(process.execPath, [outfile, "--version"], { timeout: processTimeoutMs }),
        (error) => error.stderr.includes(forbiddenEvaluation),
      );
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
}
