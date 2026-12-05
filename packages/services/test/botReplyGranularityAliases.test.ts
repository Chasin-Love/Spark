import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Guard for 7az39: BOT_REPLY_GRANULARITY_OPTIONS.aliases are bot-command INPUT MATCHERS
// (resolveReplyGranularityByValue matches what the user types). A scrub once replaced the
// Chinese aliases with English display text, silently breaking /reply commands typed in
// Chinese. Display labels stay English per the product mandate; matcher aliases must keep
// every language they ever accepted. This test pins the matcher keys.
const source = readFileSync(
  new URL("../src/bots/botsService.ts", import.meta.url),
  "utf8",
);

describe("bot reply-granularity command aliases keep every language they accepted", () => {
  it.each([
    ["assistant_changes", "标准回复"],
    ["assistant_toolcalls_changes", "完整回复"],
    ["summary_changes", "摘要回复"],
    ["streaming_card", "流式卡片"],
  ])("option %s still matches its Chinese alias %s", (id, alias) => {
    const block = source.slice(source.indexOf(`id: "${id}"`));
    const aliasesStart = block.indexOf("aliases: [");
    const aliasesEnd = block.indexOf("]", aliasesStart);
    expect(aliasesStart).toBeGreaterThan(-1);
    expect(block.slice(aliasesStart, aliasesEnd)).toContain(`"${alias}"`);
  });
  it("streaming_card still matches the short form", () => {
    const block = source.slice(source.indexOf('id: "streaming_card"'));
    const aliasesStart = block.indexOf("aliases: [");
    const aliasesEnd = block.indexOf("]", aliasesStart);
    expect(block.slice(aliasesStart, aliasesEnd)).toContain('"流式"');
  });
});
