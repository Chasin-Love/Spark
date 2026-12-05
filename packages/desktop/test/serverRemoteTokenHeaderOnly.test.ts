import { describe, expect, it } from "vitest";
import {
  authenticatedUrl,
  fetchHostCapability,
  fetchServerInfo,
} from "../src/host/serverRemoteConnection";

// 45a: the remote server token goes in the Authorization header only, never in the address.
describe("45a remote server token is header-only", () => {
  const target = { url: "https://srv.example.test", token: "secret-token" } as never;
  it("the address never carries the token", () => {
    const out = authenticatedUrl("https://srv.example.test/api/server-info", target);
    expect(out).toBe("https://srv.example.test/api/server-info");
    expect(out).not.toContain("secret-token");
    expect(authenticatedUrl("wss://srv.example.test/ws", target)).not.toContain("token");
  });
  it("server-info and host-capability requests send Bearer and a clean URL", async () => {
    const seen: Array<{ url: string; auth?: string }> = [];
    const fetchImpl = (async (url: string, init?: { headers?: Record<string, string> }) => {
      seen.push({ url, auth: init?.headers?.authorization });
      return { ok: false, status: 401, json: async () => ({}) };
    }) as never;
    await fetchServerInfo("https://srv.example.test/api/server-info", target, fetchImpl).catch(() => undefined);
    await fetchHostCapability("https://srv.example.test/api/rpc-host-capability", target, fetchImpl).catch(() => undefined);
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.auth).toBe("Bearer secret-token");
      expect(s.url).not.toContain("secret-token");
      expect(s.url).not.toContain("token=");
    }
  });
  it("still warns, never blocks, on plain http to a public host", () => {
    const warned: string[] = [];
    const orig = console.warn;
    console.warn = (m: string) => void warned.push(String(m));
    try {
      expect(authenticatedUrl("http://203.0.113.9/api/server-info", target)).toBe("http://203.0.113.9/api/server-info");
    } finally {
      console.warn = orig;
    }
    expect(warned.join(" ")).toContain("clear text");
  });
});
