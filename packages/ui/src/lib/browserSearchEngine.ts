// Item 30: which web search the browser address bar uses for words that are not a site.
// Stored on this device only. Default is DuckDuckGo: no account, no sign-in, and no search provider tied to the app vendor.
export const BROWSER_SEARCH_ENGINE_KEY = "spark-browser-search-engine:v1";

export const BROWSER_SEARCH_ENGINES = [
  { id: "duckduckgo", label: "DuckDuckGo", template: "https://duckduckgo.com/?q=%s" },
  { id: "startpage", label: "Startpage", template: "https://www.startpage.com/do/search?q=%s" },
  { id: "brave", label: "Brave Search", template: "https://search.brave.com/search?q=%s" },
  { id: "mojeek", label: "Mojeek", template: "https://www.mojeek.com/search?q=%s" },
] as const;

export type BrowserSearchEngineId = (typeof BROWSER_SEARCH_ENGINES)[number]["id"];
export const DEFAULT_BROWSER_SEARCH_ENGINE: BrowserSearchEngineId = "duckduckgo";

export function readBrowserSearchEngine(): BrowserSearchEngineId {
  try {
    const stored = globalThis.localStorage?.getItem(BROWSER_SEARCH_ENGINE_KEY);
    return BROWSER_SEARCH_ENGINES.find((e) => e.id === stored)?.id ?? DEFAULT_BROWSER_SEARCH_ENGINE;
  } catch {
    return DEFAULT_BROWSER_SEARCH_ENGINE;
  }
}

export function writeBrowserSearchEngine(id: BrowserSearchEngineId): void {
  try {
    globalThis.localStorage?.setItem(BROWSER_SEARCH_ENGINE_KEY, id);
  } catch {
    // Storage not available: the choice only lasts until the window closes.
  }
}

export function browserSearchTemplate(id: BrowserSearchEngineId = readBrowserSearchEngine()): string {
  return (BROWSER_SEARCH_ENGINES.find((e) => e.id === id) ?? BROWSER_SEARCH_ENGINES[0]).template;
}
