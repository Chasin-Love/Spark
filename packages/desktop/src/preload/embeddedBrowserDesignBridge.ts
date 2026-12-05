import { EMBEDDED_BROWSER_DESIGN_BRIDGE, EmbeddedBrowserWebviewChannels } from "@spark/shared";

// Design runtime page -> host forwarding (docs/browser-use/2026-11-03-browser-design-mode-spec.md, section 2).
// The runtime calls `window.postMessage({ __zcodeDesign: 1, events })` in the page main world; here the preload's isolated world receives it,
// accepting only messages from its own window to itself, namespaced and within the size cap, then sendToHost to the host.
// Page scripts can still forge such messages: host-side parsing validates field by field and truncates, and the result can only become context the user sees and can delete.

type SendToHost = (channel: string, payload: unknown) => void;

const utf8 = new TextEncoder();

/** Returns the events array when legal, otherwise null (not from its own window, missing namespace, wrong structure or too large). */
export function readEmbeddedBrowserDesignMessage(
  event: Pick<MessageEvent, "data" | "source">,
  targetWindow: Window,
): unknown[] | null {
  if (event.source !== targetWindow) return null;
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return null;
  const envelope = data as Record<string, unknown>;
  if (envelope[EMBEDDED_BROWSER_DESIGN_BRIDGE.messageKey] !== 1) return null;
  if (!Array.isArray(envelope.events) || envelope.events.length === 0) return null;
  let bytes: number;
  try {
    // The cap counts UTF-8 bytes (multibyte characters like Chinese count at their real size)
    bytes = utf8.encode(JSON.stringify(envelope.events)).byteLength;
  } catch {
    return null;
  }
  return bytes <= EMBEDDED_BROWSER_DESIGN_BRIDGE.maxMessageBytes ? envelope.events : null;
}

/**
 * Whether the keypress's real target is an editable element. composedPath crosses the Shadow DOM to reach the innermost input;
 * keys in a same-origin iframe do not bubble to the top document and cannot arrive here anyway.
 */
function isEditableKeyTarget(event: KeyboardEvent): boolean {
  for (const node of event.composedPath()) {
    if (!(node instanceof Element)) continue;
    if (node instanceof HTMLElement && node.isContentEditable) return true;
    if (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT") {
      return true;
    }
  }
  return false;
}

/**
 * Cmd/Ctrl + Z on the page (Shift for redo). Accepts only real browser-dispatched keys (isTrusted, which a page dispatchEvent cannot forge),
 * judging the key target in the capture phase, before the page's own handlers; with focus in a page input, undoing input belongs to the page and the host is not notified.
 */
export function readEmbeddedBrowserDesignUndoKey(event: KeyboardEvent): { redo: boolean } | null {
  if (!event.isTrusted || event.repeat || event.altKey) return null;
  if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return null;
  return isEditableKeyTarget(event) ? null : { redo: event.shiftKey };
}

export function installEmbeddedBrowserDesignBridge(
  targetWindow: Window,
  sendToHost: SendToHost,
): () => void {
  const handleMessage = (event: MessageEvent): void => {
    const events = readEmbeddedBrowserDesignMessage(event, targetWindow);
    if (events) sendToHost(EmbeddedBrowserWebviewChannels.DesignEvents, events);
  };
  const handleKeyDown = (event: KeyboardEvent): void => {
    const undo = readEmbeddedBrowserDesignUndoKey(event);
    if (undo) sendToHost(EmbeddedBrowserWebviewChannels.DesignUndoShortcut, undo);
  };
  targetWindow.addEventListener("message", handleMessage);
  targetWindow.addEventListener("keydown", handleKeyDown, true);
  return () => {
    targetWindow.removeEventListener("message", handleMessage);
    targetWindow.removeEventListener("keydown", handleKeyDown, true);
  };
}
