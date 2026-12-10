import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(resolve(__dirname, "../src", p), "utf8");
const root = (p: string) => readFileSync(resolve(__dirname, "../../..", "apps/spark-cli/packages/bootstrap", p), "utf8");

// Spark item 24: Settings toggle "Record model input/output for debugging", OFF by default.
describe("model IO recording toggle wiring", () => {
  it("has a Switch row, default off, and en-US text", () => {
    expect(src("settingsPageHelpers.tsx")).toContain("settings.modelIoRecording");
    expect(src("SettingsPage.tsx")).toContain("sharedSettings?.modelIoRecordingEnabled === true");
    const en = src("i18n/locales/en-US.ts");
    expect(en).toContain("settings.modelIoRecording\"");
    expect(en).toContain("settings.modelIoRecordingDescription");
    expect(en).toMatch(/Record model input\/output for debugging/);
  });
  it("is sent to the runtime on every preference sync", () => {
    expect(src("Root.tsx").match(/modelIoRecordingEnabled: appSettings\.modelIoRecordingEnabled === true/g)?.length).toBe(2);
    expect(src("hooks/useSettingService.ts")).toContain("modelIoRecordingEnabled");
  });
  it("shared schema defaults recording to false", () => {
    expect(readFileSync(resolve(__dirname, "../../shared/src/zcode-protocol/index.ts"), "utf8")).toContain("recordingEnabled: z.boolean().default(false)");
    expect(root("src/zcode-protocol/model-io-preferences.ts")).toContain("setModelIoRecordingEnabled");
  });
});
