import { describe, expect, it } from "vitest";
import { resolveBrowserInput } from "@/embeddedBrowserHelpers.js";
import { browserSearchTemplate, DEFAULT_BROWSER_SEARCH_ENGINE } from "@/lib/browserSearchEngine.js";
import { completeBareNavigateUrl } from "../../desktop/src/main/browserView/browserCommandState.js";

const T = "https://duckduckgo.com/?q=%s";
describe("item 30 address bar input", () => {
  it("keeps full URLs and bare domains working", () => {
    expect(resolveBrowserInput("https://youtube.com", T)).toBe("https://youtube.com");
    expect(resolveBrowserInput("youtube.com", T)).toBe("https://youtube.com");
    expect(resolveBrowserInput("www.x.com/a", T)).toBe("https://www.x.com/a");
    expect(resolveBrowserInput("localhost:3000", T)).toBe("http://localhost:3000");
    expect(resolveBrowserInput("192.168.1.5", T)).toBe("http://192.168.1.5");
  });
  it("turns one word into its .com form", () => {
    expect(resolveBrowserInput("youtube", T)).toBe("https://youtube.com");
    expect(resolveBrowserInput(" YouTube ", T)).toBe("https://youtube.com");
  });
  it("a number alone is a search, not a .com", () => {
    expect(resolveBrowserInput("2024", T)).toBe("https://duckduckgo.com/?q=2024");
    expect(completeBareNavigateUrl("2024")).toBe("2024");
  });
  it("searches for anything else", () => {
    expect(resolveBrowserInput("best 3d fps game", T)).toBe("https://duckduckgo.com/?q=best%203d%20fps%20game");
    expect(resolveBrowserInput("c++", T)).toContain("duckduckgo.com/?q=c%2B%2B");
  });
  it("never searches dangerous schemes, and empty is nothing", () => {
    expect(resolveBrowserInput("javascript:alert(1)", T)).toBeNull();
    expect(resolveBrowserInput("   ", T)).toBeNull();
  });
  it("defaults to DuckDuckGo", () => {
    expect(DEFAULT_BROWSER_SEARCH_ENGINE).toBe("duckduckgo");
    expect(browserSearchTemplate()).toContain("duckduckgo.com");
  });
  it("agent navigation completes bare addresses but never searches", () => {
    expect(completeBareNavigateUrl("youtube")).toBe("https://youtube.com");
    expect(completeBareNavigateUrl("youtube.com/x")).toBe("https://youtube.com/x");
    expect(completeBareNavigateUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(completeBareNavigateUrl("https://a.com")).toBe("https://a.com");
    expect(completeBareNavigateUrl("javascript:alert(1)")).toBe("javascript:alert(1)");
    expect(completeBareNavigateUrl("two words")).toBe("two words");
  });
});
