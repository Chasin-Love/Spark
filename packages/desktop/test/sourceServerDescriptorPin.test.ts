import { describe, expect, it, vi } from "vitest";
import {
  assertDescriptorMatchesPin,
  descriptorSha256,
  keepSecureArchiveUrls,
  resolveDescriptorPin,
} from "../src/host/sourceServerDescriptorPin";

// 45b: the release description is checked against a fixed fingerprint; archive addresses must be https.
describe("45b source server descriptor pin", () => {
  const text = '{"schemaVersion":1}\n';
  const good = descriptorSha256(text);
  it("a matching fingerprint passes and a different description is refused", () => {
    expect(() => assertDescriptorMatchesPin(text, good)).not.toThrow();
    expect(() => assertDescriptorMatchesPin(text + " ", good)).toThrow(/does not match the expected fingerprint/);
  });
  it("with no fingerprint it warns once and carries on", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(() => assertDescriptorMatchesPin(text, null)).not.toThrow();
      expect(() => assertDescriptorMatchesPin(text, null)).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
  it("reads the fingerprint from the environment and ignores junk", () => {
    expect(resolveDescriptorPin({ SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256: good.toUpperCase() })).toBe(good);
    expect(resolveDescriptorPin({ SPARK_SOURCE_SERVER_DESCRIPTOR_SHA256: "nope" })).toBeNull();
    expect(resolveDescriptorPin({})).toBeNull();
  });
  it("keeps https addresses and plain http only for this computer", () => {
    expect(
      keepSecureArchiveUrls([
        "https://cdn.example.test/a.tgz",
        "http://cdn.example.test/a.tgz",
        "http://127.0.0.1:8080/a.tgz",
        "http://localhost/a.tgz",
        "ftp://x/a",
        "not a url",
      ]),
    ).toEqual(["https://cdn.example.test/a.tgz", "http://127.0.0.1:8080/a.tgz", "http://localhost/a.tgz"]);
  });
});
