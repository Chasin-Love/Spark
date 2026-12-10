import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Source-text test (weak): the preview-channel refresh must return before checkForUpdates when updates are off.
describe("preview channel refresh respects the updates-off switch", () => {
  const src = readFileSync(
    resolve(__dirname, "../../desktop/src/main/autoUpdater.ts"),
    "utf8",
  );
  it("checks the disabled flag before calling checkForUpdates", () => {
    const start = src.indexOf('const nextChannel: ElectronReleaseChannel = receivePreviewUpdates');
    expect(start).toBeGreaterThan(0);
    const end = src.indexOf(".checkForUpdates()", start);
    expect(end).toBeGreaterThan(start);
    expect(src.slice(start, end)).toContain("autoUpdaterDisabledForProductFlavor");
  });
});
