import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repositoryRoot = new URL("../../", import.meta.url);

const ARMS_SPECIFIER = "@arms/rum-electron";

async function readJson(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, repositoryRoot), "utf8"));
}

function rootPath(relativePath) {
  return fileURLToPath(new URL(relativePath, repositoryRoot));
}

async function collectSourceFiles(relativeDir) {
  const entries = await readdir(rootPath(relativeDir), {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx|mts|cts)$/u.test(entry.name))
    .map((entry) => `${entry.parentPath}/${entry.name}`);
}

test("F3: the ARMS RUM SDK stays dropped from the desktop build", async () => {
  const [rootManifest, desktopManifest] = await Promise.all([
    readJson("package.json"),
    readJson("packages/desktop/package.json"),
  ]);

  assert.equal(
    desktopManifest.dependencies?.[ARMS_SPECIFIER],
    undefined,
    "packages/desktop must not depend on the ARMS SDK",
  );
  assert.equal(
    desktopManifest.devDependencies?.[ARMS_SPECIFIER],
    undefined,
    "packages/desktop must not dev-depend on the ARMS SDK",
  );

  const patchedDependencies = rootManifest.pnpm?.patchedDependencies ?? {};
  assert.ok(
    !Object.keys(patchedDependencies).some((key) => key.startsWith(`${ARMS_SPECIFIER}@`)),
    "root package.json must not carry a pnpm patch for the ARMS SDK",
  );
  assert.ok(
    !existsSync(rootPath("patches/@arms__rum-electron@0.0.3.patch")),
    "the ARMS SDK pnpm patch file must be removed",
  );

  const sourceFiles = await collectSourceFiles("packages/desktop/src");
  assert.ok(sourceFiles.length > 0, "desktop source scan must not be empty");
  const offenders = [];
  for (const file of sourceFiles) {
    const text = await readFile(file, "utf8");
    if (text.includes(ARMS_SPECIFIER)) {
      offenders.push(file);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "no desktop source file may reference the ARMS SDK specifier",
  );

  const [bundleScript, builderConfig] = await Promise.all([
    readFile(new URL("packages/desktop/scripts/bundle.mjs", repositoryRoot), "utf8"),
    readFile(new URL("packages/desktop/electron-builder.config.js", repositoryRoot), "utf8"),
  ]);
  assert.ok(
    !bundleScript.includes('"@babel/runtime"'),
    "bundle.mjs must not verify the ARMS-only @babel/runtime closure",
  );
  assert.ok(
    !builderConfig.includes('"@babel/runtime"'),
    "electron-builder.config.js must not inject the ARMS-only @babel/runtime closure",
  );

  assert.ok(
    existsSync(rootPath("packages/desktop/src/main/armsRumNoop.ts")),
    "the production no-op ARMS facade must exist",
  );
});
