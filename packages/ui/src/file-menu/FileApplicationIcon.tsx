import { useState } from "react";
import { AppWindow } from "lucide-react";
import { cn } from "@/components/lib/utils.js";

/** System app icon shared by file menus; a missing image or load failure must not leave blank icon slots in different entries. */
export function FileApplicationIcon({
  applicationId,
  iconDataUrl,
  className,
}: {
  applicationId: string;
  iconDataUrl?: string;
  className?: string;
}) {
  const source = iconDataUrl?.trim();
  const iconKey = `${applicationId}\u0000${source ?? ""}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const classes = cn("size-4 shrink-0", className);
  // Menu rows are reused as files switch; failures are recorded per app and source, so the previous app's failure is not carried to a new app.
  return source && failedKey !== iconKey ? (
    <img
      key={iconKey}
      alt=""
      aria-hidden="true"
      className={cn(classes, "object-contain")}
      data-slot="file-application-icon"
      onError={() => setFailedKey(iconKey)}
      src={source}
    />
  ) : (
    <AppWindow
      aria-hidden="true"
      className={cn(classes, "text-foreground-subtle")}
      data-slot="file-application-icon-fallback"
    />
  );
}
