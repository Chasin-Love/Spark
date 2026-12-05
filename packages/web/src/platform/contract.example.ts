import { createWebPlatform } from "#src/platform/index.js";

export async function saveBrowserFileExample(data: ArrayBuffer) {
  // here success means the download was initiated; the browser provides no actual on-disk result.
  return createWebPlatform().saveFile!({ data, suggestedName: "report.pdf" });
}
