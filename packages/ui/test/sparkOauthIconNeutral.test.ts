import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("sign-in provider icons are the same neutral badges as the provider cards", () => {
  const src = readFileSync(resolve(import.meta.dirname, "../src/lib/oauthProviderIcon.tsx"), "utf8");
  it("does not import the real Z.ai or BigModel marks", () => {
    expect(src).not.toContain("provider-icons/logo-zai.svg");
    expect(src).not.toContain("provider-icons/logo-bigmodel.svg");
  });
  it("uses the neutral badges", () => {
    expect(src).toContain("model-provider-neutral-zai.svg");
    expect(src).toContain("model-provider-neutral-bigmodel.svg");
  });
});
