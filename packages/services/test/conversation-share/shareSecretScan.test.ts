import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findShareSecrets, findShareSecretsInRows } from "../../src/conversation-share/shareSecretScan";

describe("share secret scan (#10)", () => {
  it("finds common key shapes and reports only the kind", () => {
    const text = [
      "key sk-ant-abcdefghijklmnop1234",
      "gh ghp_abcdefghijklmnopqrstuvwx",
      "aws AKIAABCDEFGHIJKLMNOP",
      "-----BEGIN RSA PRIVATE KEY-----",
      'password = "hunter2hunter2"',
    ].join("\n");
    const kinds = findShareSecrets(text);
    expect(kinds).toEqual(
      expect.arrayContaining([
        "Anthropic API key",
        "GitHub token",
        "AWS access key id",
        "private key block",
        "password or secret assignment",
      ]),
    );
    expect(JSON.stringify(kinds)).not.toContain("hunter2");
  });
  it("stays quiet on ordinary text and scans nested rows", () => {
    expect(findShareSecrets("Please fix the login page and the password field label.")).toEqual([]);
    expect(findShareSecretsInRows([{ a: { b: "token ghp_abcdefghijklmnopqrstuvwx" } }])).toEqual(["GitHub token"]);
    expect(findShareSecretsInRows([{ n: 1 }])).toEqual([]);
  });
  it("is wired as a warning, never a block", () => {
    const src = readFileSync(
      new URL("../../src/conversation-share/conversationShareService.ts", import.meta.url),
      "utf8",
    );
    const at = src.indexOf("findShareSecretsInRows([row])");
    expect(at).toBeGreaterThan(0);
    const block = src.slice(at, at + 500);
    expect(block).toContain("publishWarnings.push");
    expect(block).not.toContain("throw");
  });
});
