import { describe, expect, it } from "vitest";
import { isSshSecurityWarning } from "../src/hooks/sshSecurityWarning.js";
import { createHostKeyVerifier } from "../../server/src/remote/sshHostKeyMemory.js";

describe("ssh security warning pop-up", () => {
  it("matches the real server warning text", () => {
    const messages: string[] = [];
    const file = `${process.env["TMPDIR"] || "/tmp"}/spark-ssh-warn-${Date.now()}.json`;
    const verify = createHostKeyVerifier({ host: "Example.org", port: 22, file, warn: (m) => messages.push(m) });
    expect(verify("aa")).toBe(true);
    expect(verify("bb")).toBe(true); // changed: still connects
    expect(isSshSecurityWarning(messages[0]!)).toBe(false); // first-seen note is not a pop-up
    expect(isSshSecurityWarning(messages[1]!)).toBe(true);
  });
  it("ignores ordinary lines", () => {
    expect(isSshSecurityWarning("deploy complete")).toBe(false);
    expect(isSshSecurityWarning("")).toBe(false);
  });
});
