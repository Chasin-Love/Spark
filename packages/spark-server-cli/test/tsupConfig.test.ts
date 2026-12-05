import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectBareModuleSpecifiers } from "../src/packaging/stageDependencies.js";
import { SERVER_CLI_DEFINES } from "../tsup.config.js";
import { loadBuiltinProviderConfig } from "../../../scripts/builtin-provider-config.mjs";

describe("server cli tsup config", () => {
  it("embeds the selected environment's Built-in config used by Server Core", async () => {
    const expected = await loadBuiltinProviderConfig();
    expect(JSON.parse(SERVER_CLI_DEFINES.__SPARK_BUILTIN_PROVIDER_CONFIG_JSON__)).toBe(
      expected.content,
    );
  });

  it("embeds the product version and the Source Server compatibility floor", () => {
    const rootPackageJson = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../../package.json"), "utf8"),
    ) as { version: string; zcodeCompatibility?: { minCompatibleVersion?: string } };

    expect(JSON.parse(SERVER_CLI_DEFINES.__SPARK_VERSION__)).toBe(rootPackageJson.version);
    // without this define, shared's SPARK_MIN_COMPATIBLE_VERSION would fall back to the product version,
    // and Desktop<->remote Server compatibility judging would lose its independent floor.
    expect(JSON.parse(SERVER_CLI_DEFINES.__SPARK_MIN_COMPATIBLE_VERSION__)).toBe(
      rootPackageJson.zcodeCompatibility?.minCompatibleVersion ?? rootPackageJson.version,
    );
  });
});

const execFileAsync = promisify(execFile);
const packageRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const tsupCli = join(dirname(require.resolve("tsup/package.json")), "dist/cli-default.js");

describe("real ESM Server bundle", () => {
  let runtimeDir = "";

  beforeAll(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), "zcode-server-bundle-"));
    await execFileAsync(process.execPath, [tsupCli, "--out-dir", runtimeDir, "--silent"], {
      cwd: packageRoot,
      timeout: 25_000,
    });
    await writeFile(join(runtimeDir, "package.json"), '{"type":"module"}\n', "utf8");
    await symlink(
      resolve(packageRoot, "../../node_modules"),
      join(runtimeDir, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
  }, 45_000);

  afterAll(async () => {
    if (runtimeDir) await rm(runtimeDir, { recursive: true, force: true });
  });

  it("loads the real ESM Server CLI bundle before handling a version probe", async () => {
    // Bug cause: source tests never go through real ESM bundling, and a simulated release package never loads real services.
    // only executing the actual ESM artifact catches the startup crash from the indirect dependency yazl's require("fs").
    const { stdout } = await execFileAsync(
      process.execPath,
      [join(runtimeDir, "server-cli.js"), "--version", "--json"],
      {
        cwd: runtimeDir,
        // do not inherit the test loader; the release entry must start on Node's own module resolution rules.
        env: { ...process.env, NODE_OPTIONS: "" },
        timeout: 10_000,
      },
    );
    expect(JSON.parse(stdout)).toEqual({
      product: "zcode-server",
      version: expect.any(String),
    });
  });

  it("keeps the Feishu SDK as a staged runtime dependency of Server Core", async () => {
    // Bug cause: once the SDK is inlined into ESM, its CJS dependencies requiring Node builtins throw Dynamic require;
    // esbuild lazy-init runs only once, retries get a half-initialized module, and the remote Feishu long connection reports
    // "EventDispatcher is not a constructor". The SDK must stay a bare import, carried with the package by staging.
    const source = await readFile(join(runtimeDir, "server-core.js"), "utf8");
    expect(source).not.toContain("@larksuiteoapi/node-sdk/es/index.js");
    expect(source).not.toContain("@larksuiteoapi/node-sdk/lib/index.js");
    expect(collectBareModuleSpecifiers(source)).toContain("@larksuiteoapi/node-sdk");
  });
});
