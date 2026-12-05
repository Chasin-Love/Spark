import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HIDE_NOTIFICATION_CONTENT_KEY } from "../src/lib/taskNotificationOrchestrator.js";

const src = (p: string) => readFileSync(join(__dirname, "../src", p), "utf8");

describe("47j notification privacy switch", () => {
  it("has its text in every locale", () => {
    for (const l of ["en-US", "ja-JP", "ko-KR", "ru-RU", "zh-CN"]) {
      const s = src(`i18n/locales/${l}.ts`);
      expect(s).toContain('"settings.hideNotificationContent"');
      expect(s).toContain('"settings.hideNotificationContentDescription"');
    }
  });
  it("is registered in the settings search index (its searchId type)", () => {
    const idx = src("settings-search/settingsSearchIndex.ts");
    expect(idx).toContain('id: "settings.hideNotificationContent"');
    expect(idx).toContain('description: "settings.hideNotificationContentDescription"');
  });
  it("is shown in settings and writes the key the notifier reads, off by default", () => {
    expect(src("settingsPageHelpers.tsx")).toContain("<HideNotificationContentSetting />");
    const c = src("settings/HideNotificationContentSetting.tsx");
    expect(c).toContain("HIDE_NOTIFICATION_CONTENT_KEY");
    expect(c).toContain('setItem(HIDE_NOTIFICATION_CONTENT_KEY, "1")');
    expect(HIDE_NOTIFICATION_CONTENT_KEY).toBe("spark.notifications.hideContent");
  });
});
