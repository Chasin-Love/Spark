import { useState } from "react";
import { GlobeIcon } from "lucide-react";

function BrowserTabFaviconImage({ faviconUrl }: { faviconUrl: string }) {
  const [hasFailed, setHasFailed] = useState(false);

  if (hasFailed) return <GlobeIcon className="size-3.5" />;

  return (
    <img
      src={faviconUrl}
      alt=""
      className="size-3.5 rounded-sm object-contain"
      draggable={false}
      // The renderer loading a guest favicon directly carries a localhost Referer,
      // and hotlink-protected CDNs return 403; disabling referrer matches the web guest's own successful requests.
      referrerPolicy="no-referrer"
      onError={() => setHasFailed(true)}
    />
  );
}

/** The favicon shared by Browser and Browser Use; a stable globe placeholder on request failure. */
export function BrowserTabFavicon({ faviconUrl }: { faviconUrl?: string | null }) {
  if (!faviconUrl) return <GlobeIcon className="size-3.5" />;

  return <BrowserTabFaviconImage key={faviconUrl} faviconUrl={faviconUrl} />;
}
