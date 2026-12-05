import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("phone-bot decisions stay in place (#22-#27, warn never block)", () => {
  const bots = read("bots/botsService.ts");
  it("#22 private bots start guarded, not locked yolo", () => {
    expect(bots).toContain('const BOT_FORCED_MODE = "guarded"');
  });
  it("#23 bind code is 10 hex chars and wrong codes are counted", () => {
    expect(bots).toContain('randomBytes(5).toString("hex")');
    expect(bots).toContain("badBindAttempts += 1");
  });
  it("#24 attachments warn about local paths, hosts and size, never throw for them", () => {
    expect(bots).toContain("message names a file on this machine");
    expect(bots).toContain("(no allow-list)");
    expect(bots).toContain("larger than 5 MiB");
  });
  it("#25 a webhook bot with no secret warns", () => {
    expect(bots).toContain("accepts messages with NO secret check");
  });
  it("#26 weixin sender mismatch warns", () => {
    expect(bots).toContain("is not the bound user");
  });
  it("#27 task list is not filtered by provider label unless asked", () => {
    expect(read("session/taskIndexRepo.ts")).toContain('process.env.SPARK_HIDE_NON_AGENT_TASKS !== "1") return;');
  });
});
