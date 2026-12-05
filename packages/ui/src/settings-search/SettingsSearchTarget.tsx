import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { SettingsSearchId } from "@/settings-search/settingsSearchIndex.js";

export const SettingsSearchTargetContext = createContext<{ id: SettingsSearchId } | null>(null);

export function useSettingsSearchTarget(id: SettingsSearchId | undefined) {
  const target = useContext(SettingsSearchTargetContext);
  const ref = useRef<HTMLDivElement>(null);
  const [expiredTarget, setExpiredTarget] = useState<typeof target>(null);
  const matched = id !== undefined && target?.id === id;
  const highlighted = matched && expiredTarget !== target;
  useEffect(() => {
    if (!matched) return;
    // Sections may mount asynchronously; the real settings row consumes the target, so a timed scroll does not run ahead of the control appearing.
    ref.current?.scrollIntoView({ block: "center", behavior: "instant" });
    ref.current?.focus({ preventScroll: true });
    // The navigation target is kept, and using it directly to control the background color would make the highlight permanent. Only let this prompt expire,
    // without clearing navigation or focus; rounds are distinguished by the target object, so an old callback will not clear a highlight that was hit again.
    const timer = window.setTimeout(() => setExpiredTarget(target), 2000);
    return () => window.clearTimeout(timer);
  }, [matched, target]);
  return { ref, highlighted };
}
