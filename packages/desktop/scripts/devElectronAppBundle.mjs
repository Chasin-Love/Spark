import { access, cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, posix } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const DEV_ELECTRON_PROTOCOL_SCHEME = "zcode";
export const DEV_ELECTRON_APP_NAME = "ZCode Dev";
export const DEV_ELECTRON_APP_BUNDLE_ID = "dev.zcode.app.development";
// Copy layout version; see the fingerprint notes in prepareDevElectronAppBundle.
export const DEV_ELECTRON_BUNDLE_FORMAT = 3;
const execFileAsync = promisify(execFile);

async function signDevElectronApp(appPath) {
  // Since Electron 42 notifications require a valid signature; the signature of the original npm runtime may be incomplete, and it must be re-signed after the identity is changed.
  // Ad-hoc signing is applied only to the ignored dev copy; official releases still use the existing certificate and notarization flow.
  await execFileAsync("/usr/bin/codesign", [
    "--deep",
    "--force",
    "--sign",
    "-",
    "--preserve-metadata=entitlements,flags,runtime",
    appPath,
  ]);
}

function escapeXml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}

function replacePlistString(plist, key, value) {
  const pattern = new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*(</string>)`, "u");
  if (!pattern.test(plist)) {
    throw new Error(`Dev Electron Info.plist is missing ${key}`);
  }
  return plist.replace(
    pattern,
    (_match, prefix, suffix) => `${prefix}${escapeXml(value)}${suffix}`,
  );
}

function appendProtocolDeclaration(plist) {
  if (plist.includes(`<string>${DEV_ELECTRON_PROTOCOL_SCHEME}</string>`)) {
    return plist;
  }

  const closingDictIndex = plist.lastIndexOf("</dict>");
  if (closingDictIndex < 0) {
    throw new Error("Dev Electron Info.plist is missing its root dict");
  }

  const protocolDeclaration = `\n\t<key>CFBundleURLTypes</key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>CFBundleURLName</key>\n\t\t\t<string>${DEV_ELECTRON_APP_NAME}</string>\n\t\t\t<key>CFBundleURLSchemes</key>\n\t\t\t<array>\n\t\t\t\t<string>${DEV_ELECTRON_PROTOCOL_SCHEME}</string>\n\t\t\t</array>\n\t\t</dict>\n\t</array>\n`;
  return `${plist.slice(0, closingDictIndex)}${protocolDeclaration}${plist.slice(closingDictIndex)}`;
}

/**
 * Write the product identity and the spark URL scheme into the macOS local Dev runtime.
 * The Info.plist of raw Electron has no CFBundleURLTypes, so the system can only hand spark to
 * com.github.Electron; only the launch copy is modified here, to avoid polluting the Electron in node_modules.
 */
export function patchDevElectronInfoPlist(plist) {
  let patched = replacePlistString(plist, "CFBundleDisplayName", DEV_ELECTRON_APP_NAME);
  patched = replacePlistString(patched, "CFBundleIdentifier", DEV_ELECTRON_APP_BUNDLE_ID);
  patched = replacePlistString(patched, "CFBundleName", DEV_ELECTRON_APP_NAME);
  return appendProtocolDeclaration(patched);
}

export function resolveDevElectronAppBundlePath({ runtimeRoot, electronVersion, arch }) {
  return posix.join(runtimeRoot, `${electronVersion}-${arch}`, `${DEV_ELECTRON_APP_NAME}.app`);
}

export async function prepareDevElectronAppBundle({
  electronAppPath,
  runtimeRoot,
  electronVersion,
  arch,
  signApp = signDevElectronApp,
}) {
  const appPath = resolveDevElectronAppBundlePath({ runtimeRoot, electronVersion, arch });
  const infoPlistPath = posix.join(appPath, "Contents", "Info.plist");
  const sourceExecutablePath = posix.join(electronAppPath, "Contents", "MacOS", "Electron");
  const existingExecutablePath = posix.join(appPath, "Contents", "MacOS", "Electron");
  // The identity fingerprint of the source binary, written outside the .app: putting it inside Contents would pollute the bundle structure.
  const sourceStampPath = posix.join(dirname(appPath), ".zcode-dev-electron-source.json");
  // Reason for the fix: this used to read the two Electron executables (~100MB+ each) fully into memory for an equals comparison,
  // paying one full disk read on every dev start. The source binary is produced by unpacking the npm package; recording its size+mtime
  // is enough to decide whether a re-copy is needed, semantically equivalent and with constant-order cost.
  //
  // Do not compare the mtime of "source and copy" directly: even with preserveTimestamps, cp rounds the mtime
  // to milliseconds, so the source's sub-millisecond precision is necessarily lost and the two sides are never equal, which amounts to having no cache.
  //
  // The format field records the layout version of the copy: increment it on a layout fix (for example a symlink policy change),
  // so that an existing old copy is also judged as needing a re-copy even when the source binary has not changed.
  const sourceStats = await stat(sourceExecutablePath).catch(() => undefined);
  const sourceStamp = sourceStats
    ? JSON.stringify({
        format: DEV_ELECTRON_BUNDLE_FORMAT,
        size: sourceStats.size,
        mtimeMs: sourceStats.mtimeMs,
      })
    : undefined;
  let needsCopy = true;
  try {
    const existingInfoPlist = await readFile(infoPlistPath, "utf8");
    await access(existingExecutablePath);
    const existingStamp = await readFile(sourceStampPath, "utf8");
    needsCopy =
      !existingInfoPlist.includes(`<string>${DEV_ELECTRON_APP_BUNDLE_ID}</string>`) ||
      !existingInfoPlist.includes(`<string>${DEV_ELECTRON_PROTOCOL_SCHEME}</string>`) ||
      sourceStamp === undefined ||
      existingStamp !== sourceStamp;
  } catch {
    // The directory does not exist or its source is not a bundle generated by this tool; below, run one full copy.
  }

  if (needsCopy) {
    // Delete only the ignored runtime directory generated this time, and never touch node_modules or user data.
    await rm(appPath, { recursive: true, force: true });
    await rm(sourceStampPath, { force: true });
    await mkdir(dirname(appPath), { recursive: true });
    // verbatimSymlinks must be on: Electron Framework.framework is organized internally by relative symlinks
    // (Resources -> Versions/Current/Resources, Current -> A). By default fs.cp rewrites
    // relative links into absolute paths pointing to node_modules; the main process can still read them, but macOS sandboxed child processes such as GPU / network
    // are only allowed to read this bundle directory, and following links out of it is blocked, showing up as
    // "icudtl.dat not found in bundle" and then "GPU process isn't usable. Goodbye.".
    await cp(electronAppPath, appPath, { recursive: true, verbatimSymlinks: true });
    const patchedInfoPlist = patchDevElectronInfoPlist(await readFile(infoPlistPath, "utf8"));
    await writeFile(infoPlistPath, patchedInfoPlist, "utf8");
    await signApp(appPath);
    // The fingerprint is written last: on a mid-way failure the next run still judges a re-copy as needed, and no half-finished cache is left.
    if (sourceStamp !== undefined) await writeFile(sourceStampPath, sourceStamp, "utf8");
  }

  return {
    appPath,
    executablePath: posix.join(appPath, "Contents", "MacOS", "Electron"),
  };
}
