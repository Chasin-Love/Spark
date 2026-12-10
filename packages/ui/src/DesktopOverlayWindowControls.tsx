import { DesktopWindowControls } from "@/DesktopWindowControls.js";

/** A full-page overlay would cover the workspace window controls; use the root node's platform marker to restore the Windows/Linux window entries. */
export function DesktopOverlayWindowControls() {
  return (
    <div className="absolute right-1 top-1 z-30 mt-px mr-px hidden h-12 items-center px-2 [app-region:no-drag] platform-windows-desktop:flex platform-linux-desktop:flex">
      <DesktopWindowControls />
    </div>
  );
}
