// v35: Glance. Alt+click on a file link in chat opens a floating preview instead of a side-pane tab.
// Own code; the idea comes from Zen's Glance (behaviour only, Zen is MPL-2.0).
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";

const GLANCE_EVENT = "spark:glance-request";

export function isGlanceClick(event: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): boolean {
  return Boolean(event.altKey) && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export function requestGlance(target: MessageFileLinkTarget): void {
  window.dispatchEvent(new CustomEvent<MessageFileLinkTarget>(GLANCE_EVENT, { detail: target }));
}

export function addGlanceListener(listener: (target: MessageFileLinkTarget) => void): () => void {
  const handler = (event: Event) => {
    const target = (event as CustomEvent<MessageFileLinkTarget>).detail;
    if (!target || typeof target.path !== "string") return;
    listener(target);
  };
  window.addEventListener(GLANCE_EVENT, handler);
  return () => window.removeEventListener(GLANCE_EVENT, handler);
}

/** Short language badge text and colour from the file extension. */
export function glanceBadgeFor(path: string): { text: string; color: string } {
  const leaf = path.split(/[\\/]/).pop() ?? path;
  const dot = leaf.lastIndexOf(".");
  const ext = dot > 0 ? leaf.slice(dot + 1).toLowerCase() : "";
  const text = (ext || "file").slice(0, 3).toUpperCase();
  let hash = 0;
  for (const ch of ext || "file") hash = (hash * 31 + ch.charCodeAt(0)) % 360;
  return { text, color: `hsl(${hash} 55% 42%)` };
}
