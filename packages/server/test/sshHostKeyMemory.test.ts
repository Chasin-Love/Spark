import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync as rf } from "node:fs";
import { checkAndRememberHostKey, createHostKeyVerifier } from "../src/remote/sshHostKeyMemory.js";

const file = () => join(mkdtempSync(join(tmpdir(), "khm-")), "v2", "known.json");
describe("ssh host key memory (warn, never block)", () => {
  it("first seen is remembered, same key matches, a different key is flagged", () => {
    const f = file();
    expect(checkAndRememberHostKey({ file: f, host: "H.example", port: 22, fingerprint: "aa" })).toBe("first-seen");
    expect(checkAndRememberHostKey({ file: f, host: "h.example", port: 22, fingerprint: "aa" })).toBe("match");
    expect(checkAndRememberHostKey({ file: f, host: "h.example", port: 22, fingerprint: "bb" })).toBe("changed");
    expect(checkAndRememberHostKey({ file: f, host: "h.example", port: 22, fingerprint: "bb" })).toBe("changed");
  });
  it("the verifier always returns true and warns loudly on change", () => {
    const f = file();
    const msgs: string[] = [];
    const v = createHostKeyVerifier({ host: "s", port: 2222, file: f, warn: (m) => msgs.push(m) });
    expect(v("aa")).toBe(true);
    expect(v("bb")).toBe(true);
    expect(msgs[0]).toContain("Remembered");
    expect(msgs[1]).toContain("CHANGED");
  });
  it("stores only the fingerprint", () => {
    const f = file();
    checkAndRememberHostKey({ file: f, host: "s", port: 22, fingerprint: "aa" });
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual({ "s:22": "aa" });
  });
  it("unwritable location still connects", () => {
    const blocker = join(mkdtempSync(join(tmpdir(), "khm-")), "afile");
    writeFileSync(blocker, "x");
    const v = createHostKeyVerifier({ host: "s", port: 22, file: join(blocker, "x.json"), warn: () => {} });
    expect(v("aa")).toBe(true);
  });
  it("connect config carries the verifier and sha256", () => {
    const src = rf(join(import.meta.dirname, "../src/remote/sshAuth.ts"), "utf8");
    expect(src).toContain('hostHash: "sha256"');
    expect(src).toContain("createHostKeyVerifier(");
  });
});
