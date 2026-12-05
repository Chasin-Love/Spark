import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import {
  SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV,
  SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV,
} from "@spark/provider-node";
import {
  SEA_ZCODE_BUILTIN_PROVIDER_CONFIG_ASSET_KEY,
  prepareCliProviderRuntimeEnv,
} from "../src/provider-runtime-env.js";

const temporaryDirectories: string[] = [];

test.afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

test("preserves explicitly injected provider runtime paths", async () => {
  const prepared = await prepareCliProviderRuntimeEnv({
    argv: ["--prompt", "hello"],
    env: {
      [SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]: "/injected/zcode-builtin.json",
      [SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]: "/injected/personal.json",
    },
  });

  assert.deepEqual(prepared, {
    [SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]: "/injected/zcode-builtin.json",
    [SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]: "/injected/personal.json",
  });
});

test("resolves the development ZCode Built-in Config and shared Personal Config", async () => {
  const root = await temporaryDirectory();
  const entrypoint = join(root, "apps/spark-cli/packages/cli/src/main.ts");
  const sparkBuiltinFilePath = join(root, "config/provider/zcode-builtin.json");
  await mkdir(dirname(entrypoint), { recursive: true });
  await mkdir(dirname(sparkBuiltinFilePath), { recursive: true });
  // Bundled config is located by the real entry path (after symlink resolution); the entry file must really exist.
  await writeFile(entrypoint, "");
  await writeFile(sparkBuiltinFilePath, EMPTY_RELEASE);

  const prepared = await prepareCliProviderRuntimeEnv({
    argv: ["tui"],
    dataBaseDir: join(root, "home"),
    entrypoint,
    env: {},
    appVersion: "test-version",
    platform: "test-platform",
  });

  // #75: cached vendor downloads are not adopted by default; the bundled baseline is the active config; the hash path only appears on opt-in.
  assert.equal(prepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV], sparkBuiltinFilePath);
  const optInPrepared = await prepareCliProviderRuntimeEnv({
    argv: ["tui"],
    dataBaseDir: join(root, "home"),
    entrypoint,
    env: { SPARK_BUILTIN_REMOTE_REFRESH: "1" },
    appVersion: "test-version",
    platform: "test-platform",
  });
  assertActiveConfigPath(optInPrepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV], join(root, "home"));
  assert.equal(
    prepared[SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV],
    join(root, "home/.spark/v2/provider_config.json"),
  );
  const activeFilePath = prepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV];

  const loginPrepared = await prepareCliProviderRuntimeEnv({
    argv: ["login"],
    dataBaseDir: join(root, "home"),
    entrypoint,
    env: {},
    appVersion: "test-version",
    platform: "test-platform",
  });
  assert.equal(loginPrepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV], activeFilePath);
  const logoutPrepared = await prepareCliProviderRuntimeEnv({
    argv: ["logout"],
    dataBaseDir: join(root, "home"),
    entrypoint,
    env: {},
    appVersion: "test-version",
    platform: "test-platform",
  });
  assert.equal(logoutPrepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV], activeFilePath);
  // The temp directory itself may go through symlinks (macOS /tmp, /var); bundled config reports the real path.
  assert.equal(
    prepared.SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE,
    await realpath(sparkBuiltinFilePath),
  );
  await assert.rejects(access(join(dirname(activeFilePath!), "zcode-builtin-refresh.json")));
});

test("materializes the SEA config in the fixed environment resource path, separate from downloads", async () => {
  const root = await temporaryDirectory();
  const sparkBuiltinContent = EMPTY_RELEASE;
  let reads = 0;
  const prepared = await prepareCliProviderRuntimeEnv({
    argv: ["--prompt", "hello"],
    dataBaseDir: root,
    env: {},
    sea: {
      getAsset(key, encoding) {
        assert.equal(key, SEA_ZCODE_BUILTIN_PROVIDER_CONFIG_ASSET_KEY);
        assert.equal(encoding, "utf8");
        reads += 1;
        return sparkBuiltinContent;
      },
      isSea: () => true,
    },
    appVersion: "test-version",
    platform: "test-platform",
  });

  const sparkBuiltinFilePath = prepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV];
  assert.ok(sparkBuiltinFilePath);
  const optInPrepared = await prepareCliProviderRuntimeEnv({
    argv: ["--prompt", "hello"],
    dataBaseDir: root,
    env: { SPARK_BUILTIN_REMOTE_REFRESH: "1" },
    sea: {
      getAsset() {
        return sparkBuiltinContent;
      },
      isSea: () => true,
    },
    appVersion: "test-version",
    platform: "test-platform",
  });
  // #75: the hashed active copy is only used for opt-in remote refresh.
  assertActiveConfigPath(optInPrepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV], root);
  assert.deepEqual(
    JSON.parse(await readFile(sparkBuiltinFilePath, "utf8")),
    JSON.parse(sparkBuiltinContent),
  );
  assert.equal(reads, 1);
  const resource = join(
    root,
    ".spark",
    "v2",
    "runtime",
    "provider",
    "bundled",
    "zcode-builtin.json",
  );
  // #75: the default active config is the bundled baseline; cached vendor downloads must not overstep.
  assert.equal(resource, sparkBuiltinFilePath);
  assert.notEqual(resource, optInPrepared[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]);
  assert.deepEqual(JSON.parse(await readFile(resource, "utf8")), JSON.parse(sparkBuiltinContent));
  assert.equal(prepared.SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE, resource);
  await assert.rejects(access(join(dirname(sparkBuiltinFilePath), "zcode-builtin-refresh.json")));
});

test("does not resolve provider assets for commands that do not run Core", async () => {
  assert.deepEqual(
    await prepareCliProviderRuntimeEnv({
      argv: ["doctor", "--json"],
      env: {},
    }),
    {},
  );
  for (const flag of ["--help", "-h", "--version", "-v"]) {
    assert.deepEqual(
      await prepareCliProviderRuntimeEnv({
        argv: [flag],
        env: {},
      }),
      {},
    );
  }
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "zcode-cli-provider-runtime-"));
  temporaryDirectories.push(directory);
  return directory;
}

function assertActiveConfigPath(filePath: string | undefined, dataBaseDir: string): void {
  assert.ok(filePath);
  // Windows must not be falsely rejected by a slash regex; per-layer validation still covers environment, platform, version and Endpoint.
  assert.equal(
    dirname(dirname(filePath)),
    join(dataBaseDir, ".spark", "v2", "runtime", "provider", "test-platform", "test-version"),
  );
  assert.match(basename(dirname(filePath)), /^endpoint-[a-f0-9]{32}$/u);
  assert.equal(basename(filePath), "zcode-builtin.json");
}

const EMPTY_RELEASE =
  '{"schemaVersion":1,"revision":1,"config":{"providerConfigRules":{"templateRules":[],"providerRules":[]},"modelConfigRules":{"modelRules":[],"modelApiRules":[],"providerSiteRules":[],"templateModelRules":[],"builtinProviderModelRules":[]}}}';
