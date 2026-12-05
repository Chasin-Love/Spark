import { useState } from "react";
import { Settings, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * The site-settings entry on the address bar's left (spec: docs/browser-use/2026-10-08-embedded-browser-permission-governance-spec.md
 * "Site permissions settings tab"). Always a slider icon, never changing with permission requests; clicking pops the site-info bubble,
 * whose sole action "permission settings" enters a standalone settings tab. The address bar hides this entry while the URL is being edited,
 * settling no pending permission requests.
 */
export function BrowserSiteSettingsEntry({
  origin,
  onOpenSettings,
}: {
  origin: string;
  onOpenSettings?: (origin: string) => void;
}) {
  const { intl } = useSparkIntl();
  const t = (id: string) => intl.formatMessage({ id: `browser.permission.${id}` });
  // Bug cause: the popup content renders in a body portal, while the trigger sits inside the browser tab's TabsContent.
  // After clicking "permission settings", the settings tab activates and the browser tab gets display:none (forceMount, not unmounted);
  // if the popup content is still present (including the 100ms exit-animation window), the floating anchor follows the hidden trigger's size
  // to zero, and the ghost collapses into the window's top-left corner. So here open is controlled, and closing unmounts the content directly (no exit
  // animation played), guaranteeing the popup's disappearance and the tab switch complete in the same frame.
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          className="rounded-full"
          aria-label={t("siteInfo")}
          title={t("siteInfo")}
          data-testid="browser-permission-trigger"
        >
          <SlidersHorizontal />
        </Button>
      </PopoverTrigger>
      {open ? (
        <PopoverContent
          align="start"
          collisionPadding={12}
          className="w-80 max-w-[calc(100vw-24px)] gap-4 p-4"
          data-testid="browser-permission-popover"
        >
          <div
            className="min-w-0 flex-1 text-ui-lg font-medium break-words"
            data-testid="browser-permission-origin"
          >
            {origin}
          </div>
          <Button
            type="button"
            variant="ghost"
            className="justify-start"
            disabled={!onOpenSettings}
            data-testid="browser-permission-open-settings"
            onClick={() => {
              setOpen(false);
              onOpenSettings?.(origin);
            }}
          >
            <Settings className="size-4" />
            {t("settings")}
          </Button>
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
