const { open } = require("node:fs/promises");
const { resolve } = require("node:path");

const signScriptPath = resolve(__dirname, "../../../scripts/sign-windows.ps1");

async function isWindowsPortableExecutable(filePath) {
  // Reason for the fix: the pnpm collector of electron-builder 26.17 packs all of sharp's all-platform
  // optionalDependencies (darwin/linux variants, Mach-O/ELF formats) into app.asar.unpacked by the lockfile graph,
  // and the signApp stage, when walking the unpacked directory, sends them to Windows signing; vsigntool/DigiCert token
  // goes into a bad state after handling non-PE input, and all later signatures in the same job fail in a chain with 0x8010006a
  // (seen in CI on 2026-10-26: the first cluster of pure win32 PE signatures was all green, and from the second cluster on all were rejected).
  // Windows Authenticode is meaningful only for PE; skip only when the magic number was read successfully and confirmed not to be MZ;
  // an open/read failure must be thrown upward (review CR-01: a read failure silently treated as non-PE would let
  // a real PE go unsigned without failing the build; the signing chain must fail closed).
  let fileHandle;
  try {
    fileHandle = await open(filePath, "r");
    const magic = Buffer.alloc(2);
    const { bytesRead } = await fileHandle.read(magic, 0, 2, 0);
    if (bytesRead < 2) {
      return false;
    }
    return magic[0] === 0x4d && magic[1] === 0x5a;
  } finally {
    if (fileHandle !== undefined) {
      await fileHandle.close();
    }
  }
}

async function sign(configuration) {
  if (configuration.isNest) {
    // Bugfix: electron-builder calls the Windows signer multiple times by sha1/sha256,
    // but this vsigntool wrapper itself completes the full signing flow, and signing again only adds uncertainty.
    // Nested signing is skipped here, and the first call is used as the standard, to avoid the same file being processed repeatedly.
    return;
  }

  if ((await isWindowsPortableExecutable(configuration.path)) === false) {
    console.log(`[sign-windows-hook] skip non-PE file: ${configuration.path}`);
    return;
  }

  // require at the call site: destructuring at module load time would freeze the original spawnSync reference, and tests could not replace it.
  const { spawnSync } = require("node:child_process");
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      signScriptPath,
      "-FilePath",
      configuration.path,
    ],
    {
      stdio: "inherit",
      env: process.env,
    },
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `[sign-windows-hook] vsigntool failed for ${configuration.path} with code ${result.status ?? "unknown"}`,
    );
  }
}

module.exports = sign;
module.exports.sign = sign;
module.exports.isWindowsPortableExecutable = isWindowsPortableExecutable;
