import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const target = process.argv[2];
const readyMarkerNames = {
  main: ".main-build-ready",
  host: ".host-build-ready",
  preload: ".preload-build-ready",
  // The scheduler has become an independent tsup target, and onSuccess calls the same marker script.
  // The old whitelist lacked this target, so the production build still failed with unknown target after the bundle succeeded.
  scheduler: ".scheduler-build-ready",
  // Extension process (docs/plugins/extension-host.md §12.1): an independent tsup target, and dev.mjs waits for it to be ready.
  "extension-host": ".extension-host-build-ready",
};

if (!Object.hasOwn(readyMarkerNames, target)) {
  throw new Error(`unknown ready marker target: ${target ?? "<empty>"}`);
}

const readyMarkerPath = resolve(root, "out", readyMarkerNames[target]);

mkdirSync(dirname(readyMarkerPath), { recursive: true });

// The CLI-level onSuccess of tsup is triggered separately by each sub-build, and cannot represent the whole desktop build being complete.
// Here it is changed so that main/host/preload each write an independent marker, and dev.mjs starts Electron only after all three are ready.
writeFileSync(readyMarkerPath, `${new Date().toISOString()}\n`, "utf8");
