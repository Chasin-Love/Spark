import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveHelpAppConfig } from "@spark/shared";

// Real code: the shipped default.json goes through the real help-config resolver.
describe("bundled help defaults are vendor neutral", () => {
  const local = JSON.parse(
    readFileSync(new URL("../../../config/default.json", import.meta.url), "utf8"),
  );
  it("has no community or feedback link, so those Help entries stay hidden", () => {
    const resolved = resolveHelpAppConfig(undefined, local);
    expect(resolved.community_urls?.["en-US"]).toBeUndefined();
    expect(resolved.community_urls?.["zh-CN"]).toBeUndefined();
    expect(resolved.feedback_url).toBeUndefined();
    expect(resolved.feedback_use_external_form).toBe(false);
  });
  it("names no vendor host", () => {
    const text = JSON.stringify(local);
    expect(text).not.toMatch(/feishu|discord|zhipu|z\.ai|bigmodel/i);
  });
});
