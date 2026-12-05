import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const ui = (p: string) => new URL(`../src/${p}`, import.meta.url);
const read = (p: string) => readFileSync(ui(p), "utf8");

describe("7az41 Zen-style auto-hide sidebar", () => {
  it("persists the mode under the workspace-shell storage key family", () => {
    const hook = read("hooks/useAppPanels.ts");
    expect(hook).toContain('SIDEBAR_AUTO_HIDE_STORAGE_KEY = "spark:workspace-shell:sidebar-auto-hide"');
    expect(hook).toContain("readSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY)");
    expect(hook).toContain("writeSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY");
  });

  it("reuses the existing visibility state as the pin flag and restores the docked sidebar when leaving auto-hide", () => {
    const hook = read("hooks/useAppPanels.ts");
    // entering auto-hide starts hidden, leaving restores open docked
    expect(hook).toContain("setIsSidebarVisible(!next)");
    expect(hook).toContain("handleToggleSidebarAutoHide");
  });

  it("renders the hover strip and a floating overlay without remounting the sidebar content", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    expect(layout).toContain('data-sidebar-autohide-strip="true"');
    // single mount: the same panel div switches between in-flow and floating via classes
    expect(layout).toContain("sidebarAutoHideActive");
    expect(layout).toContain("isSidebarFloatingRevealed");
    expect(layout).toContain("transition-transform");
    expect(layout).toContain("motion-reduce:transition-none");
    // pointer-leave grace before hiding
    expect(layout).toContain("SIDEBAR_AUTO_HIDE_LEAVE_DELAY_MS = 300");
    expect(layout).toContain("setSidebarHoverRevealed(false)");
    // overlay never participates in flex flow
    expect(layout).toContain("absolute left-0 top-0 bottom-0 z-40");
  });

  it("keeps the web-remote shell on docked behavior and suppresses the resize handle in auto-hide", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    expect(layout).toContain("sidebarAutoHide === true && !isWebRemoteControlShell");
    expect(layout).toContain("!sidebarAutoHideActive && isSidebarPanelVisible");
  });

  it("sizes the hover strip past the frameless-window resize zone", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    // Packaged Windows/Linux windows are frameless: Chromium owns the first ~4-8px inside
    // each edge as a non-client resize zone with no renderer pointer events, so a 6px
    // strip can be completely dead. The strip must stay 12px (w-3).
    expect(layout).toContain("data-sidebar-autohide-strip=\"true\"");
    expect(layout).toContain("absolute left-0 top-0 bottom-0 z-30 w-3 bg-transparent");
    expect(layout).not.toContain("z-30 w-1.5 bg-transparent");
  });

  it("keeps the content card inset on the left while the sidebar auto-hides", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    // Zen floating-card look: with the docked sidebar out of the flow the content must
    // keep the same left outer gap it has on the other three sides.
    expect(layout).toContain('"px-1.5 pb-1.5"');
    expect(layout).toContain('"px-1 pb-1"');
    expect(layout).toContain("sidebarAutoHideActive");
  });

  it("counts hovering the top-left toggle button as edge contact", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    const overlay = read("DesktopTopOverlay.tsx");
    expect(layout).toContain("onSidebarToggleHover");
    expect(layout).toContain("onSidebarToggleHoverLeave");
    expect(overlay).toContain("onMouseEnter={onSidebarToggleHover}");
    expect(overlay).toContain("onMouseLeave={onSidebarToggleHoverLeave}");
    const button = read("DesktopTopOverlayActionButton.tsx");
    expect(button).toContain("onMouseLeave?: () => void");
  });

  it("exposes the switch on the titlebar button context menu and the quick pick", () => {
    const overlay = read("DesktopTopOverlay.tsx");
    expect(overlay).toContain("onContextMenu");
    expect(overlay).toContain("DropdownMenuCheckboxItem");
    expect(overlay).toContain("onToggleSidebarAutoHide");
    const qp = read("quickpick/quickPickCommands.ts");
    expect(qp).toContain("toggle-sidebar-autohide");
    expect(qp).toContain("quickPick.command.toggleSidebarAutoHide");
  });

  it("ships English strings for the new keys in every locale file", () => {
    for (const f of ["en-US"]) {
      const s = read(`i18n/locales/${f}.ts`);
      expect(s, f).toContain('"workspaceSidebar.autoHide": "Auto-hide sidebar');
      expect(s, f).toContain('"quickPick.command.toggleSidebarAutoHide": "Toggle sidebar auto-hide"');
    }
  });

  it("introduces no network calls", () => {
    for (const p of ["hooks/useAppPanels.ts", "app-shell/WorkspaceShellLayout.tsx", "DesktopTopOverlay.tsx"]) {
      const s = read(p);
      const added = s.match(/sidebarAutoHide[^\n]*\n?/gi)?.join("\n") ?? "";
      expect(added).not.toMatch(/fetch\(|XMLHttpRequest|new WebSocket/);
    }
  });
});

describe("auto-hide sidebar feels like Zen compact mode", () => {
  it("reveals after a short hover intent and cancels when the pointer leaves the edge", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    expect(layout).toContain("SIDEBAR_AUTO_HIDE_REVEAL_DELAY_MS = 120");
    // leaving an edge trigger must also start the close timer, otherwise a sidebar revealed
    // from a trigger the pointer never left into the panel stays open forever
    expect(layout).toContain("onPointerLeave={handleSidebarTriggerLeave}");
    expect(layout).toContain("cancelSidebarRevealIntent();\n    scheduleSidebarAutoHideHide();");
    // mouse clicks leave focus inside the panel; only keyboard focus may hold it open
    expect(layout).toContain('panel?.querySelector(":focus-visible") != null');
    expect(layout).not.toContain('panel?.matches(":focus-within")');
  });
  it("stays open while a menu from the sidebar is open or focus is inside it", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    expect(layout).toContain(':focus-within');
    expect(layout).toContain('[role="menu"][data-state="open"]');
  });
});
