import { useState } from "react";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import {
  BROWSER_SEARCH_ENGINES,
  readBrowserSearchEngine,
  writeBrowserSearchEngine,
  type BrowserSearchEngineId,
} from "@/lib/browserSearchEngine.js";

/** Item 30: the search engine for words typed in the browser address bar. English text only. */
export function BrowserSearchEngineSetting() {
  const [engine, setEngine] = useState<BrowserSearchEngineId>(readBrowserSearchEngine);
  return (
    <SettingsRow
      searchId="settings.browserSearchEngine"
      label="Address bar search engine"
      description="Used when you type words that are not a website. No account needed; stored on this device only."
      control={
        <select
          aria-label="Address bar search engine"
          data-testid="browser-search-engine"
          value={engine}
          onChange={(event) => {
            const next = event.target.value as BrowserSearchEngineId;
            setEngine(next);
            writeBrowserSearchEngine(next);
          }}
          className="h-8 rounded-md border border-[var(--color-border)] bg-[var(--color-popover)] px-2 text-ui-base text-foreground"
        >
          {BROWSER_SEARCH_ENGINES.map((e) => (
            <option key={e.id} value={e.id}>
              {e.label}
            </option>
          ))}
        </select>
      }
    />
  );
}
