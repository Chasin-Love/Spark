import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { ArrowLeft, LoaderCircle } from "lucide-react";
import { type WebRemoteControlMobileNavigationIntent } from "@spark/shared";
import { Button } from "@/components/ui/button.js";
import { WebRemoteControlThemeMenu } from "@/WebRemoteControlThemeMenu.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { WebRemoteControlTaskViewReporter } from "@/web-remote-control/index.js";
import type { WebRemoteControlTerminalTransportState } from "@/root/types.js";
import type { WebRemoteControlWorkspaceSwitcherApi } from "@/root/types.js";
import { useWebRemoteControlTerminalTransportState } from "@/webRemoteControlTerminalTransportState.js";

type WebRemoteControlMobilePage = "home" | "chat";

function hasMobileHistoryPage(
  state: unknown,
  page: WebRemoteControlMobilePage,
): state is { forgeMobilePage: WebRemoteControlMobilePage } {
  return (
    typeof state === "object" &&
    state !== null &&
    "forgeMobilePage" in state &&
    state.forgeMobilePage === page
  );
}

function recordMobileChatHistory() {
  if (typeof window === "undefined") {
    return;
  }

  const state: unknown = window.history.state;
  if (hasMobileHistoryPage(state, "chat")) {
    return;
  }

  if (hasMobileHistoryPage(state, "home")) {
    window.history.replaceState({ ...state, forgeMobilePage: "chat" }, "");
  } else {
    window.history.pushState({ forgeMobilePage: "chat" }, "");
  }
}

function resolveInitialWebRemoteControlMobilePage(
  initialNavigationIntent?: WebRemoteControlMobileNavigationIntent,
): WebRemoteControlMobilePage {
  if (initialNavigationIntent === "chat") {
    return "chat";
  }

  // Bugfix: on mobile, refreshing on the chat page loses React memory state, but the browser keeps the current history.state.
  // Here we reuse the history state written when clicking into the chat page, avoiding a refresh that restores task selection yet lands back on the task home.
  if (typeof window !== "undefined" && hasMobileHistoryPage(window.history.state, "chat")) {
    return "chat";
  }

  return "home";
}

export function WebRemoteControlMobileShell({
  children,
  isMobileViewport = true,
  activeTaskId,
  activeWorkspaceIdentity,
  activeWorkspacePath,
  taskViewEnabled = true,
  chatContent,
  chatOverlay,
  initialNavigationIntent,
  isSidePaneOpen = false,
  onCloseSidePane,
  renderTaskHome,
  renderChatHeader,
  sidePaneContent,
  switcher,
  webRemoteControlTerminalTransportState,
}: {
  children?: ReactNode;
  isMobileViewport?: boolean;
  switcher: WebRemoteControlWorkspaceSwitcherApi;
  activeWorkspacePath: string;
  activeWorkspaceIdentity?: string;
  activeTaskId: string | null;
  taskViewEnabled?: boolean;
  initialNavigationIntent?: WebRemoteControlMobileNavigationIntent;
  isSidePaneOpen?: boolean;
  onCloseSidePane?: () => void;
  renderTaskHome: (options: {
    navigateToChat(): void;
    setSwitching(switching: boolean): void;
  }) => ReactNode;
  renderChatHeader: (options: { onBackHome: () => void }) => ReactNode;
  chatContent: ReactNode;
  chatOverlay?: ReactNode;
  sidePaneContent?: ReactNode;
  webRemoteControlTerminalTransportState?: WebRemoteControlTerminalTransportState;
}) {
  const { intl } = useSparkIntl();
  const [currentPage, setCurrentPage] = useState<WebRemoteControlMobilePage>(() =>
    resolveInitialWebRemoteControlMobilePage(initialNavigationIntent),
  );
  const [switchingWorkspace, setSwitchingWorkspace] = useState(false);
  const terminalTransportState = useWebRemoteControlTerminalTransportState(
    webRemoteControlTerminalTransportState,
  );
  const shouldInertChatSurface = Boolean(sidePaneContent) && isSidePaneOpen;

  const navigateToChat = useCallback(() => {
    setCurrentPage("chat");
  }, []);

  const navigateHome = useCallback(() => {
    // The chat may be the first history entry, so the browser cannot go back. The arrow returns to the list directly and syncs history for refresh recovery.
    setCurrentPage("home");
    const state: unknown = window.history.state;
    if (hasMobileHistoryPage(state, "chat")) {
      window.history.replaceState({ ...state, forgeMobilePage: "home" }, "");
    }
  }, []);

  useEffect(() => {
    // The initial intent is consumed only on navigation change; breakpoint resume must not replay a stale chat intent over the Home the user already returned to.
    if (initialNavigationIntent === "chat") setCurrentPage("chat");
  }, [initialNavigationIntent]);

  useLayoutEffect(() => {
    if (isMobileViewport && currentPage === "chat") recordMobileChatHistory();
  }, [isMobileViewport, currentPage]);

  useEffect(() => {
    if (!isMobileViewport || typeof window === "undefined") {
      return;
    }

    const handlePopState = (event: PopStateEvent) => {
      const nextPage = hasMobileHistoryPage(event.state, "chat") ? "chat" : "home";
      setCurrentPage(nextPage);
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [isMobileViewport]);

  // Bugfix: on mobile, chat/sidebar are flex subtrees, and the default min-width:auto would stretch the drawer to a long message's
  // min-content width; narrow screens then clip the body from the left. Explicitly allow shrink along the whole width chain,
  // so subagent output, process panels and body text wrap inside the drawer.
  return (
    <>
      <WebRemoteControlTaskViewReporter
        enabled={
          taskViewEnabled &&
          (!isMobileViewport ||
            (currentPage === "chat" && !shouldInertChatSurface && !switchingWorkspace))
        }
        activeTaskId={activeTaskId}
        workspacePath={activeWorkspacePath}
        workspaceIdentity={activeWorkspaceIdentity}
        switcher={switcher}
      />
      {isMobileViewport ? (
        <div className="relative flex h-full min-h-0 min-w-0 flex-col bg-background">
          {currentPage === "home" ? (
            <section className="flex h-full min-h-0 min-w-0 flex-col" data-mobile-page="home">
              {renderTaskHome({ navigateToChat, setSwitching: setSwitchingWorkspace })}
            </section>
          ) : (
            <section
              className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
              data-mobile-page="chat"
            >
              <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-header px-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={intl.formatMessage({
                    id: "webRemoteControl.mobileShell.backHome",
                  })}
                  onClick={navigateHome}
                >
                  <ArrowLeft className="size-4" />
                </Button>
                <span className="min-w-0 flex-1 truncate text-ui-base font-medium">
                  {intl.formatMessage({ id: "webRemoteControl.mobileShell.chatTitle" })}
                </span>
                <WebRemoteControlThemeMenu />
              </div>
              {renderChatHeader({ onBackHome: navigateHome })}
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                <main
                  className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                  aria-hidden={shouldInertChatSurface ? true : undefined}
                  data-mobile-chat-surface={shouldInertChatSurface ? "inert" : undefined}
                  inert={shouldInertChatSurface ? true : undefined}
                >
                  {/* Bugfix: when the phone sidebar is open, the bottom composer is covered by the drawer.
                  If the chat area stayed in the interaction tree, controls such as model selection would be hidden but still hit by the browser,
                  causing the misleading "button not clickable". The covered chat surface is set to inert here,
                  so the right drawer is the only interactive area. */}
                  {chatContent}
                </main>
                {sidePaneContent ? (
                  <div
                    className={[
                      "absolute inset-0 z-30 transition-opacity duration-200 ease-out",
                      isSidePaneOpen ? "opacity-100" : "pointer-events-none opacity-0",
                    ].join(" ")}
                    aria-hidden={!isSidePaneOpen}
                    data-mobile-side-pane-overlay="true"
                  >
                    <button
                      type="button"
                      className="absolute inset-0 bg-background/60 backdrop-blur-[1px]"
                      aria-label={intl.formatMessage({ id: "sidePane.collapse" })}
                      onClick={onCloseSidePane}
                    />
                    <div
                      className={[
                        "absolute top-0 right-0 h-full w-[min(88vw,28rem)] max-w-full border-l border-border bg-background shadow-2xl transition-transform duration-200 ease-out",
                        isSidePaneOpen ? "translate-x-0" : "translate-x-full",
                      ].join(" ")}
                    >
                      {/* Bugfix: phone remote control used to render the side pane as a bottom vertical panel,
                      which squeezed the chat area and did not look like the desktop right sidebar. It is changed to a right overlay drawer,
                      covering only the phone chat area and not changing the desktop split layout. */}
                      {sidePaneContent}
                    </div>
                  </div>
                ) : null}
                {chatOverlay ? (
                  <div
                    className="pointer-events-none absolute inset-0 z-40"
                    data-mobile-chat-overlay="true"
                  >
                    {/* Bugfix: the find box belongs to the chat visual area, but must not become a descendant of the inert chat surface.
                    A standalone overlay keeps the drawer isolation, while file change search can still be focused, toggled and closed. */}
                    <div className="pointer-events-auto">{chatOverlay}</div>
                  </div>
                ) : null}
              </div>
            </section>
          )}

          {switchingWorkspace ? (
            <div
              className="absolute inset-0 z-40 flex items-center justify-center bg-background/72 backdrop-blur-[1px]"
              aria-live="polite"
              aria-busy="true"
            >
              <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle shadow-sm">
                <LoaderCircle className="size-4 animate-spin" />
                {intl.formatMessage({ id: "common.loading" })}
              </div>
            </div>
          ) : null}
          {terminalTransportState === "reconnecting" ? (
            <div
              className="pointer-events-none absolute top-3 left-1/2 z-50 flex -translate-x-1/2 justify-center px-3"
              aria-live="polite"
              aria-busy="true"
              data-web-remote-control-reconnect-notice="true"
            >
              <div className="flex max-w-[calc(100vw-1.5rem)] items-center gap-2 rounded-lg border border-border bg-toast px-3 py-2 text-ui-base text-foreground shadow-lg">
                <LoaderCircle className="size-4 shrink-0 animate-spin text-foreground-subtle" />
                <span className="min-w-0 whitespace-nowrap">
                  {intl.formatMessage({ id: "webRemoteControl.mobileShell.reconnecting" })}
                </span>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        children
      )}
    </>
  );
}
