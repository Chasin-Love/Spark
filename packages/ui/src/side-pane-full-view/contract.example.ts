/**
 * Standard call example of side-pane-full-view: the shell only issues commands through the controller, and visibility is all derived read-only from fullView.
 */
import type {
  SidePaneFullViewController,
  SidePaneFullViewHostMode,
} from "@/side-pane-full-view/contract.js";

export function exampleSidePaneFullView(controller: SidePaneFullViewController): {
  mode: SidePaneFullViewHostMode;
  sidebarVisible: (isSidebarVisible: boolean) => boolean;
} {
  // When a panel tab is activated switch back to the panel surface; the conversation tab / the menu "Open in full view" switches to the conversation surface.
  controller.setSurface("side-pane");
  const fullView = controller.fullView;
  return {
    mode: !fullView ? "normal" : fullView.surface === "conversation" ? "conversation" : "floating",
    sidebarVisible: (isSidebarVisible) => isSidebarVisible && fullView === null,
  };
}
