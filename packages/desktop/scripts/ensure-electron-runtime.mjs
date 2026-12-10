import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);

async function installedBinary(packageRoot) {
  try {
    const relativePath = (await readFile(join(packageRoot, "path.txt"), "utf8")).trim();
    if (!relativePath) return null;
    const binary = join(packageRoot, "dist", relativePath);
    await access(binary);
    return binary;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function installRuntime(packageRoot) {
  return new Promise((resolve, reject) => {
    // A new install entry connects directly to GitHub when no mirror is configured; the existing mirror is added only for the install subprocess, to avoid affecting the builder helper package download.
    const env = {
      ...process.env,
      ELECTRON_MIRROR:
        process.env.ELECTRON_MIRROR?.trim() || "https://github.com/electron/electron/releases/download/",
    };
    const child = spawn(process.execPath, [join(packageRoot, "install.js")], {
      cwd: packageRoot,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Electron installation failed (${code ?? signal})`));
    });
  });
}

export async function ensureElectronRuntime({
  packageRoot = dirname(require.resolve("electron/package.json")),
  installRuntime: install = installRuntime,
} = {}) {
  const existing = await installedBinary(packageRoot);
  if (existing) return existing;
  // Since Electron 42 there is no postinstall download; dev launches dist directly, so it must first wait for the official install to finish.
  await install(packageRoot);
  const binary = await installedBinary(packageRoot);
  if (!binary) throw new Error("Electron binary unavailable after installation");
  return binary;
}
