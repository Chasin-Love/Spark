// v116b: build ONLY the NSIS installer (Setup.exe) from the app folder that an earlier build already finished
// (dist/win-unpacked, with the install manifest and helper files that the full build's afterPack step wrote).
// It skips the slow part of the full build (collecting modules, packing app.asar, fuses) and does the same patching of the
// electron-builder NSIS templates that the full build does in beforePack, then restores the templates when it ends.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertNsisInstallerScriptCurrent,
  createBundleProcessEnvs,
  resolveElectronBuilderBinariesMirror,
  resolveElectronMirror,
} from "./bundle.mjs";
import {
  patchNsisInstallSectionFile,
  patchNsisInstallUtilFile,
  restoreNsisInstallSectionFileSync,
} from "./patch-nsis-install-section.mjs";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");
const distDir = resolve(desktopRoot, process.env.SPARK_DESKTOP_DIST_DIR || "dist");
const unpacked = join(distDir, "win-unpacked");

function fail(message) {
  console.error(`[nsis-only] ${message}`);
  process.exit(1);
}

if (!existsSync(join(unpacked, "resources", "app.asar"))) {
  fail(`no finished app folder at ${unpacked}. Run the full build first (RUN-SPARK-NATIVE-DELIVERY bat).`);
}
if (!existsSync(join(unpacked, ".spark-install-manifest"))) {
  fail(`${unpacked} has no .spark-install-manifest, so it is not a finished build. Run the full build first.`);
}
const helperDefine = join(desktopRoot, "build", "generated", "spark-process-helper-x64.nsh");
if (!existsSync(helperDefine)) {
  fail(`${helperDefine} is missing (the full build writes it). Run the full build first.`);
}
const helperPathMatch = /!define SPARK_INSTALLER_PROCESS_HELPER "([^"]+)"/.exec(readFileSync(helperDefine, "utf8"));
const helperPath = helperPathMatch?.[1]?.replaceAll("$$", "$");
if (!helperPath || !existsSync(helperPath)) {
  fail(`the installer helper named in ${helperDefine} is not at ${helperPath}. Run the full build first.`);
}

const requireFromHere = createRequire(join(desktopRoot, "package.json"));
const templatesDir = join(dirname(requireFromHere.resolve("app-builder-lib/package.json")), "templates", "nsis");
const installSectionPath = join(templatesDir, "installSection.nsh");
const installUtilPath = join(templatesDir, "include", "installUtil.nsh");

const { buildEnv, electronBuilderEnv } = createBundleProcessEnvs({
  os: "win",
  arch: "x64",
  electronMirror: resolveElectronMirror(),
  electronBuilderMirror: resolveElectronBuilderBinariesMirror(),
});
void buildEnv;

const args = [
  "exec",
  "electron-builder",
  "--config",
  "electron-builder.config.js",
  "--win",
  "nsis",
  "--x64",
  "--prepackaged",
  unpacked,
];
console.log(`[nsis-only] app folder ${unpacked}`);
console.log(`[nsis-only] pnpm ${args.join(" ")}`);
if (dryRun) {
  console.log("[nsis-only] dry run, nothing started");
  process.exit(0);
}

// v122: same stale-include guard as the full bundle; a pre-fix installer.nsh only fails minutes into makensis.
assertNsisInstallerScriptCurrent();

const restorers = [];
try {
  const a = await patchNsisInstallSectionFile(installSectionPath);
  if (a.changed) restorers.push({ filePath: installSectionPath, originalSource: a.originalSource });
  const b = await patchNsisInstallUtilFile(installUtilPath);
  if (b.changed) restorers.push({ filePath: installUtilPath, originalSource: b.originalSource });
  const result = spawnSync(process.platform === "win32" ? "pnpm.cmd" : "pnpm", args, {
    cwd: desktopRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...electronBuilderEnv },
  });
  process.exitCode = result.status ?? 1;
} finally {
  for (const r of restorers) restoreNsisInstallSectionFileSync(r);
}
