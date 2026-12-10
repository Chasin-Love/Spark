import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import enUS from "../src/i18n/locales/en-US";

const pkg = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");

describe("visible product name in English text is Spark", () => {
  it("no English UI string value contains the word Forge (real values)", () => {
    const bad = Object.entries(enUS as Record<string, string>).filter(([, v]) => /\bForge\b/.test(String(v)));
    expect(bad.map(([k]) => k)).toEqual([]);
  });
  it("About box copyright says Spark (source-text check, weak)", () => {
    const src = pkg("desktop/src/main/about.ts");
    expect(src).not.toMatch(/Copyright © \$\{year\} Forge/);
    expect(src).toContain("Copyright © ${year} Spark.");
  });
  it("other visible English messages say Spark (source-text checks, weak)", () => {
    const files: Array<[string, RegExp]> = [
      ["desktop/src/main/desktopWindowsOpenFolderContextMenu.ts", /Open in Forge"/],
      ["services/src/feedback/feedbackLogArchive.ts", /"Forge diagnostic logs"/],
      ["services/src/conversation-share/conversationShareHttpClient.ts", /newer Forge version/],
      ["services/src/conversation-share/conversationShareService.ts", /update Forge and try again/],
      ["desktop/src/extension-host/registry.ts", /update Forge"/],
      ["services/src/credential/credentialService.ts", /Forge credentials/],
      ["services/src/bots/telegramChannelRuntime.ts", /another Forge window/],
      ["services/src/bots/feishuChannelRuntime.ts", /another Forge window/],
      ["services/src/bots/weixinChannelRuntime.ts", /another Forge window/],
    ];
    for (const [file, pattern] of files) expect(pkg(file), file).not.toMatch(pattern);
  });
});
