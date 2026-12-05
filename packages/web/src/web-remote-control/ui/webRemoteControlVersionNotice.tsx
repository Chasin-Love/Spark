import { createRoot } from "react-dom/client";
import { Button } from "@spark/ui/button";
import { resolveWebRemoteControlScreenLocale } from "#src/web-remote-control/ui/webRemoteControlFailureScreen.js";

/** the underlying page stays mounted; the native modal blocks background elements and other portals, and global shortcuts are intercepted earlier by the entry. */
export function showWebRemoteControlVersionNotice(
  version: string,
  onReload: () => void,
): () => void {
  const dialog = document.createElement("dialog");
  dialog.className =
    "m-auto max-w-md rounded-2xl border border-popover-border bg-popover p-6 text-foreground shadow-lg";
  // Web files are outside the shared UI Tailwind scan directories; fluid widths avoid depending on ungenerated responsive utilities.
  dialog.style.width = "calc(100% - 2rem)";
  // an open Radix popup sets pointer-events:none on body; a top-level native modal must explicitly restore pointer events.
  dialog.style.pointerEvents = "auto";
  dialog.setAttribute("aria-labelledby", "remote-version-title");
  dialog.setAttribute("aria-describedby", "remote-version-description");
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  const zh = resolveWebRemoteControlScreenLocale(navigator.language) === "zh-CN";
  document.body.append(dialog);
  const noticeRoot = createRoot(dialog);
  noticeRoot.render(
    <div className="flex min-w-0 flex-col gap-4">
      <h2 id="remote-version-title" className="text-ui-lg font-medium">
        {zh ? "Desktop version changed" : "Desktop version changed"}
      </h2>
      <p
        id="remote-version-description"
        className="text-ui-base text-foreground-subtle break-words"
      >
        {zh
          ? `The desktop is now running ${version}. Task controls are paused. Reload to continue. Unsent attachments will not be retained.`
          : `The desktop is now running ${version}. Task controls are paused. Reload to continue. Unsent attachments will not be retained.`}
      </p>
      <Button autoFocus size="lg" className="self-end" onClick={onReload}>
        {zh ? "Reload" : "Reload"}
      </Button>
    </div>,
  );
  dialog.showModal();
  // a native modal's events still bubble to document/window, blocking the background's global shortcut handling.
  for (const type of [
    "keydown",
    "keyup",
    "keypress",
    "click",
    "pointerdown",
    "focusin",
    "focusout",
  ] as const) {
    dialog.addEventListener(type, (event) => event.stopPropagation());
  }
  return () => {
    noticeRoot.unmount();
    dialog.close();
    dialog.remove();
  };
}
