import { describe, expect, it, vi } from "vitest";
import { buildMainWindowCsp, installMainWindowCsp, resolveMainWindowCspMode } from "../src/main/mainWindowCsp.js";

describe("main window CSP (#45e)", () => {
  it("blocks objects, base hijack and cross-site forms; no remote script hosts", () => {
    const csp = buildMainWindowCsp();
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/script-src[^;]*https?:/);
    expect(csp).not.toContain("'unsafe-eval'");
  });
  it("dev origin adds eval only in dev", () => {
    expect(buildMainWindowCsp({ devOrigin: "http://localhost:5173" })).toContain("'unsafe-eval' http://localhost:5173");
  });
  it("defaults to report-only, enforce and off are explicit", () => {
    expect(resolveMainWindowCspMode(undefined)).toBe("report");
    expect(resolveMainWindowCspMode("enforce")).toBe("enforce");
    expect(resolveMainWindowCspMode("OFF")).toBe("off");
    expect(resolveMainWindowCspMode("junk")).toBe("report");
  });
  it("sets the right header on main frames only", () => {
    let handler: (d: any, cb: (r: any) => void) => void = () => {};
    const session = { webRequest: { onHeadersReceived: (h: typeof handler) => { handler = h; } } } as any;
    installMainWindowCsp(session, { mode: "report" });
    const main = vi.fn();
    handler({ resourceType: "mainFrame", responseHeaders: { a: ["b"] } }, main);
    expect(Object.keys(main.mock.calls[0][0].responseHeaders)).toContain("Content-Security-Policy-Report-Only");
    const sub = vi.fn();
    handler({ resourceType: "script" }, sub);
    expect(sub).toHaveBeenCalledWith({});
    const enforcing = { webRequest: { onHeadersReceived: (h: typeof handler) => { handler = h; } } } as any;
    installMainWindowCsp(enforcing, { mode: "enforce" });
    const m2 = vi.fn();
    handler({ resourceType: "mainFrame" }, m2);
    expect(Object.keys(m2.mock.calls[0][0].responseHeaders)).toEqual(["Content-Security-Policy"]);
  });
});
