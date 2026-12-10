// 47d / Decision 20: the local task search index must not keep secrets typed in chats in
// plain text. redactIndexSecrets replaces secret-looking values with a kind-only marker.
import { describe, expect, it } from "vitest";
import { redactIndexSecrets } from "../src/session/redactIndexSecrets.js";

describe("47d redactIndexSecrets", () => {
  it("hides private keys, api keys, tokens and jwt by kind", () => {
    const cases: Array<[string, string]> = [
      ["-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----", "[hidden private key]"],
      ["sk-ant-aaaaaaaaaaaaaaaaaaaa", "[hidden api key]"],
      ["ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "[hidden token]"],
      ["AKIAAAAAAAAAAAAAAAAA", "[hidden aws key]"],
      ["xoxb-aaaaaaaaaaaa-bbbb", "[hidden slack token]"],
      [
        "eyJaaaaaaaaaaaaaa.eyJbbbbbbbbbbbbbb.cccccccccccccccc",
        "[hidden jwt]",
      ],
    ];
    for (const [input, marker] of cases) {
      const out = redactIndexSecrets(`prefix ${input} suffix`);
      expect(out).toContain(marker);
      expect(out).not.toContain(input);
      expect(out).toContain("prefix");
      expect(out).toContain("suffix");
    }
  });

  it("hides password/secret assignments but keeps the key name", () => {
    const out = redactIndexSecrets('password: "sup3r-secret-value"');
    expect(out).toContain("password:");
    expect(out).toContain("[hidden secret]");
    expect(out).not.toContain("sup3r-secret-value");
  });

  it("leaves ordinary chat text untouched", () => {
    const text = "Can you review src/index.ts and explain the retry logic?";
    expect(redactIndexSecrets(text)).toBe(text);
  });

  it("never throws on odd input", () => {
    expect(() => redactIndexSecrets("")).not.toThrow();
    expect(redactIndexSecrets("")).toBe("");
    expect(() => redactIndexSecrets("sk-")).not.toThrow();
  });

  it("the marker names only the kind, never the value", () => {
    const out = redactIndexSecrets("token ghp_abcdefghij1234567890abcdefghij here");
    expect(out).not.toMatch(/abcdefghij/);
  });
});
