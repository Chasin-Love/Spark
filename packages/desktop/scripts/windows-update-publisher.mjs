import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { readWindowsAuthenticodeSignature } from "./powershell-command.mjs";

export async function writeWindowsUpdatePublisher({
  appOutDir,
  executableName,
  readSignature = readWindowsAuthenticodeSignature,
}) {
  // The current electron-updater skips custom verification when publisherName is missing.
  // Keep the signing identity to activate the runtime validity check; it is no longer used as a DN whitelist.
  const signature = await readSignature(join(appOutDir, `${executableName}.exe`));
  if (
    signature.status !== 0 ||
    typeof signature.subject !== "string" ||
    !signature.subject.trim()
  ) {
    throw new Error("Windows update publisher requires a valid signed application certificate");
  }
  const configPath = join(appOutDir, "resources", "app-update.yml");
  const config = parse(await readFile(configPath, "utf8"));
  if (!config || typeof config !== "object" || Array.isArray(config) || !config.provider) {
    throw new Error("Windows update configuration is missing a provider");
  }
  config.publisherName = [signature.subject.trim()];
  await writeFile(configPath, stringify(config), "utf8");
}
