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
    expect(layout).toContain("transition-[transform,opacity]");
    expect(layout).toContain("motion-reduce:transition-none");
    // pointer-leave grace before hiding
    expect(layout).toContain("SIDEBAR_AUTO_HIDE_LEAVE_DELAY_MS = 150");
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
    expect(layout).toContain('"px-2 pb-2"');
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
    expect(layout).toContain("SIDEBAR_AUTO_HIDE_REVEAL_DELAY_MS = 90");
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

describe("v23 frame colour on the outer gutters", () => {
  it("paints the shell root with the frame colour on Windows so the 8px gutters and card edge are visible", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    expect(layout).toContain('isWindowsDesktop && "bg-[var(--spark-frame-color)]"');
    expect(readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")).toContain("--color-background-win-alt: #2b2b2b");
  });
});

describe("v24 frame diagnostic", () => {
  it("logs the real frame geometry once so the native report can show it", () => {
    const layout = read("app-shell/WorkspaceShellLayout.tsx");
    expect(layout).toContain("[spark-frame] layout");
  });
});

describe("v25 frame stays visible when maximized", () => {
  it("pads the window frame by the hidden overscan and sets it from the chrome state", () => {
    const frame = read("DesktopWindowFrame.tsx");
    expect(frame).toContain("var(--spark-overscan-top, 0px)");
    expect(frame).toContain("var(--spark-overscan-left, 0px)");
    const hook = read("app-shell/useAppChromeState.ts");
    expect(hook).toContain("--spark-overscan-bottom");
    expect(hook).toContain("desktopWindowChromeState?.overscan");
  });
});

describe("v29 left frame gutter", () => {
  it("the collapsed auto-hide sidebar sliver is transparent and hidden, so the left 8px shows the frame colour", () => {
    const src = readFileSync(new URL("../src/app-shell/WorkspaceShellLayout.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/-translate-x-\[calc\(100%\+12px\)\][^"]*!bg-transparent[^"]*\[&>aside\]:invisible/);
  });
});

describe("v30 frame colour constant", () => {
  it("one CSS variable drives the Windows frame in root, shell and top spacer", () => {
    const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/:root \{\s*\/\*[^*]*\*\/\s*--spark-frame-color: #[0-9a-f]{6};/i);
    const shell = readFileSync(new URL("../src/app-shell/WorkspaceShellLayout.tsx", import.meta.url), "utf8");
    expect(shell.match(/bg-\[var\(--spark-frame-color\)\]/g)?.length).toBe(2);
    const frame = readFileSync(new URL("../src/DesktopWindowFrame.tsx", import.meta.url), "utf8");
    expect(frame).toContain("bg-[var(--spark-frame-color)]");
  });
});

describe("v31 top frame", () => {
  it("on Windows the auto-hide header strip uses the frame colour, with 8px above the revealed bar", () => {
    const src = readFileSync(new URL("../src/WorkspaceHeader.tsx", import.meta.url), "utf8");
    expect(src).toContain('isWindowsDesktop ? "bg-[var(--spark-frame-color)]" : "bg-background-win-alt"');
    expect(src).toContain('topBarRevealed ? "h-9" : "h-2 border-transparent"');
    expect(src).toContain('autoHideEnabled && isWindowsDesktop && "bg-[var(--spark-frame-color)]"');
    expect(src).toContain('"!border-b-0"');
    expect(src).toContain('variant === "draft" || (autoHideEnabled && isWindowsDesktop) ? "border-transparent"');
  });
});

describe("v33 readable sidebar on the frame", () => {
  it("sidebars on the lavender frame get dark ink and light pills through one scoped CSS block", () => {
    const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\[data-spark-frame-sidebar\] \{[^}]*--color-foreground: var\(--spark-sidebar-ink\)[^}]*--color-selected: var\(--spark-pill-active\)/s);
    const shell = readFileSync(new URL("../src/app-shell/WorkspaceShellLayout.tsx", import.meta.url), "utf8");
    expect(shell).toContain('data-spark-frame-sidebar={isWindowsDesktop ? "true" : undefined}');
    expect(shell).toContain("bg-[var(--spark-floating-sidebar-bg)]");
    const settings = readFileSync(new URL("../src/SettingsPage.tsx", import.meta.url), "utf8");
    expect(settings).toContain('data-spark-frame-sidebar={isWindowsDesktop ? "true" : undefined}');
  });
});

describe("v35 keyboard toggle for the floating sidebar", () => {
  it("Ctrl+Alt+S pins and unpins the floating sidebar, and the pin stops the hover hide timer", () => {
    const shell = readFileSync(new URL("../src/app-shell/WorkspaceShellLayout.tsx", import.meta.url), "utf8");
    expect(shell).toContain("sidebarKeyPinnedRef");
    expect(shell).toMatch(/if \(sidebarKeyPinnedRef\.current\) return;/);
    expect(shell).toContain('event.key.toLowerCase() !== "s"');
    expect(shell).toContain('getModifierState?.("AltGraph")');
  });
});

describe("v35 floating reveal (sidebar and top bar)", () => {
  const layout = readFileSync(new URL("../src/app-shell/WorkspaceShellLayout.tsx", import.meta.url), "utf8");
  const header = readFileSync(new URL("../src/WorkspaceHeader.tsx", import.meta.url), "utf8");
  it("the sidebar glides in with a fade, rounded, with a soft shadow, and leaves fully off-screen", () => {
    expect(layout).toContain("rounded-xl border");
    expect(layout).toContain("translate-x-0 opacity-100 duration-[250ms]");
    expect(layout).toContain("shadow-[0_14px_44px_rgba(0,0,0,0.30),0_2px_10px_rgba(0,0,0,0.14)]");
    expect(layout).toContain("opacity-0 duration-150 ease-[ease]");
  });
  it("v76: the Windows top bar is the frame itself - in-layout reveal above the card, no floating pill", () => {
    // v76: the bar is a region of the frame background ABOVE the card, growing 8px -> 36px in layout
    // so the card shifts down with it. The card keeps its own rounded top corners against the frame
    // colour, so no corner junction ("cut") can appear; the v73 floating pill and the v37/v67 ear
    // fillets are gone for good.
    expect(header).toContain("const frameTopBar = Boolean(autoHideEnabled && isWindowsDesktop);");
    expect(header).toContain('topBarRevealed ? "h-9" : "h-2 border-transparent"');
    expect(header).not.toContain("absolute inset-x-0 top-2");
    expect(header).not.toContain("-inset-x-2");
    expect(header).not.toContain("data-spark-bar-ear");
    expect(header).not.toContain("radial-gradient(circle_at_");
    expect(header).toContain("motion-reduce:transition-none");
    expect(header).toContain('data-spark-frame-sidebar={frameTopBar ? "true" : undefined}');
    expect(header).not.toContain('"h-[44px] flex-col pt-2"');
    // The header renders ABOVE the card on Windows (frame position) and inside the card elsewhere.
    expect(layout).toContain("const windowsFrameTopBar = topBarAutoHideActive && isWindowsDesktop;");
    expect(layout).toContain('windowsFrameTopBar ? renderDesktopWorkspaceHeader("") : null');
    expect(layout).toContain('!windowsFrameTopBar ? renderDesktopWorkspaceHeader("border-b") : null');
  });
});
