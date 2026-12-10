import type { ReactNode } from "react";
import { Keyboard } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { formatShortcutBindingLabel } from "@/shortcuts/label.js";
import type { ShortcutKeySearch } from "@/settings/useShortcutKeySearch.js";

interface ShortcutSearchBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  keySearch: ShortcutKeySearch;
  /** Armed state and inline recording are mutually exclusive: before activating key search, cancel any in-progress inline recording. */
  onArmKeySearch: () => void;
  /** Action area at the right of the search bar ("Restore all defaults" button). */
  actions?: ReactNode;
}

/** Shortcut settings page search bar: text search box + a VSCode-style "search by key combination" button. */
export function ShortcutSearchBar({
  query,
  onQueryChange,
  keySearch,
  onArmKeySearch,
  actions,
}: ShortcutSearchBarProps) {
  const { intl } = useSparkIntl();
  // Same display as VSCode: the captured key combination is shown from the left as the input box text (replacing the text search term),
  // the text filter condition still takes effect internally, and after clearing with × it returns to plain text search.
  const keyLabel =
    keySearch.binding !== null ? formatShortcutBindingLabel(keySearch.binding) : null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      {actions}
      <SettingsSearchInput
        containerClassName="w-full min-w-0 sm:ml-auto sm:w-64"
        className={keyLabel !== null ? "font-mono text-brand" : undefined}
        placeholder={intl.formatMessage({
          id: keySearch.armed
            ? "settings.shortcuts.keySearchPlaceholder"
            : "settings.shortcuts.searchPlaceholder",
        })}
        value={keyLabel ?? query}
        onChange={(e) => onQueryChange(e.target.value)}
        // The key filter continues to be ANDed with the original text condition; while a combination is shown it stays read-only, to avoid changing the search semantics.
        readOnly={keySearch.armed || keyLabel !== null}
        data-testid="settings-shortcut-search-input"
        clearLabel={intl.formatMessage({
          id: keyLabel !== null ? "settings.shortcuts.keySearchClearAria" : "settings.search.clear",
        })}
        clearTestId={
          keyLabel !== null
            ? "settings-shortcut-key-search-clear"
            : "settings-shortcut-search-clear"
        }
        onClear={
          keySearch.armed
            ? undefined
            : keyLabel !== null
              ? keySearch.clear
              : () => onQueryChange("")
        }
        trailingAction={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage({ id: "settings.shortcuts.keySearchAria" })}
            aria-pressed={keySearch.armed}
            data-testid="settings-shortcut-key-search"
            className={`rounded-full ${keySearch.armed ? "text-brand" : "text-foreground-subtle"}`}
            onClick={() => {
              if (!keySearch.armed) onArmKeySearch();
              keySearch.toggle();
            }}
          >
            <Keyboard className="size-4" aria-hidden="true" />
          </Button>
        }
      />
    </div>
  );
}
