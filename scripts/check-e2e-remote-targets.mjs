import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { extractRemoteTargetSpecs } from "../packages/desktop/scripts/r3-remote-spec-inventory.mjs";

export async function checkRemoteTargetSpecs(root = process.cwd()) {
  try {
    await access(resolve(root, "harness/remote"));
  } catch (error) {
    // The open-source tree does not contain the private queue; skip only when that directory is missing - any other IO or manifest error must still block the push.
    if (error.code === "ENOENT") return "skipped: private queue absent";
    throw error;
  }
  const queue = await readFile(resolve(root, "harness/remote/run-all-remote.sh"), "utf8");
  const actual = JSON.parse(
    await readFile(resolve(root, "packages/desktop/scripts/e2e-remote-target-specs.json"), "utf8"),
  );
  // Both readFile and query-carrying raw imports can be missed by affected selection, so this is wired into the push gate separately.
  if (JSON.stringify(actual) !== JSON.stringify(extractRemoteTargetSpecs(queue)))
    throw new Error(
      "The remote target manifest has drifted; run node harness/remote/sync-target-specs.mjs and commit the result",
    );
  return "remote target inventory matches queue";
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(`[e2e-remote-targets] ${await checkRemoteTargetSpecs()}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
