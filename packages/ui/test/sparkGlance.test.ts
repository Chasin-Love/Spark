import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { glanceBadgeFor, isGlanceClick } from "../src/lib/glanceRequest";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("v35 Glance", () => {
  it("only a plain Alt+click is a glance", () => {
    expect(isGlanceClick({ altKey: true })).toBe(true);
    expect(isGlanceClick({ altKey: false })).toBe(false);
    expect(isGlanceClick({ altKey: true, ctrlKey: true })).toBe(false);
    expect(isGlanceClick({ altKey: true, shiftKey: true })).toBe(false);
    expect(isGlanceClick({})).toBe(false);
  });
  it("is wired: file links request a glance, the shell hosts the card, Expand reuses the normal open path", () => {
    const message = src("components/ai-elements/message.tsx");
    expect(message).toContain("if (isGlanceClick(event))");
    expect(message).toContain("requestGlance(fileLink)");
    expect(src("app-shell/WorkspaceShellLayout.tsx")).toContain("<GlanceHost />");
    const host = src("GlanceHost.tsx");
    expect(host).toContain("requestWorkspacePathOpen(next)");
    expect(host).toContain("<PreviewPane");
    expect(host).toContain('testId="glance-close"');
    expect(host).toContain("absolute left-full top-4 ml-3 flex flex-col gap-3");
    expect(host).toContain("rounded-3xl");
    expect(host).toContain("backdrop-blur");
    expect(host).toContain("motion-reduce:animate-none");
  });
  it("makes a language badge from the extension", () => {
    expect(glanceBadgeFor("/a/b/server.ts").text).toBe("TS");
    expect(glanceBadgeFor("/a/Makefile").text).toBe("FIL");
    expect(glanceBadgeFor("/a/readme.md").color).toMatch(/^hsl\(/);
  });
  it("has its label in en-US", () => {
    expect(src("i18n/locales/en-US.ts")).toContain('"glance.expand"');
  });
});
