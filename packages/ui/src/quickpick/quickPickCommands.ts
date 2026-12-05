import { SPARK_FEEDBACK_AVAILABLE, SPARK_PRODUCT_DOCS_AVAILABLE } from "@/lib/productDocs.js";

export type QuickPickCommandIcon =
  | "book"
  | "browser"
  | "community"
  | "diff"
  | "feedback"
  | "folder"
  | "login"
  | "logout"
  | "message"
  | "mcp"
  | "reload"
  | "logs"
  | "settings"
  | "sidebarClose"
  | "sidebarOpen"
  | "skills"
  | "themeDark"
  | "themeLight"
  | "terminal";

export type QuickPickCommandSectionId =
  | "suggested"
  | "chat"
  | "navigation"
  | "panels"
  | "configure"
  | "app";

export const QUICK_PICK_SECTION_ORDER: QuickPickCommandSectionId[] = [
  "suggested",
  "chat",
  "navigation",
  "panels",
  "configure",
  "app",
];

export interface QuickPickCommand {
  id: string;
  sectionId: QuickPickCommandSectionId;
  titleId: string;
  icon: QuickPickCommandIcon;
  shortcut?: string;
  keywords: string[];
  disabled?: boolean;
  run: () => void | Promise<void>;
}

interface QuickPickCommandHandlers {
  createTask: () => void;
  openWorkspace: () => void;
  openSettings: () => void;
  openSkillsSettings: () => void;
  openMcpSettings: () => void;
  switchTheme: () => void;
  openFeedback: () => void | Promise<void>;
  openCommunity: () => void | Promise<void>;
  openProductDocs: () => void | Promise<void>;
  login?: () => void | Promise<void>;
  logout?: () => void | Promise<void>;
  toggleSidebar: () => void;
  /** Zen-style auto-hide mode switch (right-click menu on the titlebar button
   * exposes the same switch to mouse users). */
  toggleSidebarAutoHide?: () => void;
  toggleTerminal: () => void;
  togglePreview: () => void;
  openTerminalTab: () => void;
  openBrowserTab: () => void;
  openReviewTab: () => void;
  /** Available only when the desktop local Host provides the extension facade (docs/plugins/extension-host.md §12.1). */
  reloadExtensions?: () => void;
  /** Opens the extension log tab (§16.8): same condition as reloadExtensions. */
  openExtensionLogs?: () => void;
}

interface CreateQuickPickCommandsOptions {
  allowOpenWorkspace: boolean;
  canOpenCommunity: boolean;
  isSidebarVisible: boolean;
  isSidebarAutoHide?: boolean;
  isLoggedIn: boolean;
  supportsEmbeddedBrowser?: boolean;
  supportsTerminal?: boolean;
  supportsReview?: boolean;
  themeTarget: "dark" | "light";
  shortcuts: {
    newTask: string;
    openWorkspace: string;
    toggleSidebar: string;
    toggleTerminal: string;
  };
  handlers: QuickPickCommandHandlers;
}

export function createQuickPickCommands({
  allowOpenWorkspace,
  canOpenCommunity,
  isSidebarVisible,
  isSidebarAutoHide = false,
  isLoggedIn,
  supportsEmbeddedBrowser = true,
  supportsTerminal = true,
  supportsReview = true,
  themeTarget,
  shortcuts,
  handlers,
}: CreateQuickPickCommandsOptions): QuickPickCommand[] {
  const commands: QuickPickCommand[] = [
    {
      id: "new-task",
      sectionId: "suggested",
      titleId: "quickPick.command.newTask",
      icon: "message",
      shortcut: shortcuts.newTask,
      keywords: ["new", "task", "task", "new task", "create task"],
      run: handlers.createTask,
    },
    {
      id: "open-workspace",
      sectionId: "suggested",
      titleId: "quickPick.command.openWorkspace",
      icon: "folder",
      shortcut: shortcuts.openWorkspace,
      keywords: ["open", "workspace", "folder", "project", "open", "folder", "project"],
      disabled: !allowOpenWorkspace,
      run: handlers.openWorkspace,
    },
    {
      id: "suggested-settings",
      sectionId: "suggested",
      titleId: "quickPick.command.settings",
      icon: "settings",
      keywords: ["settings", "preferences", "config", "settings"],
      run: handlers.openSettings,
    },
    {
      id: "toggle-sidebar",
      sectionId: "panels",
      titleId: "quickPick.command.toggleSidebar",
      icon: isSidebarVisible ? "sidebarClose" : "sidebarOpen",
      shortcut: shortcuts.toggleSidebar,
      keywords: ["sidebar", "left sidebar", "toggle sidebar", "sidebar", "side bar", "toggle sidebar"],
      run: handlers.toggleSidebar,
    },
    ...(handlers.toggleSidebarAutoHide
      ? [
          {
            id: "toggle-sidebar-autohide",
            sectionId: "panels",
            titleId: "quickPick.command.toggleSidebarAutoHide",
            icon: isSidebarAutoHide ? "sidebarOpen" : "sidebarClose",
            keywords: [
              "sidebar",
              "auto-hide",
              "autohide",
              "auto hide sidebar",
              "compact sidebar",
              "floating sidebar",
              "zen",
            ],
            run: handlers.toggleSidebarAutoHide,
          } satisfies QuickPickCommand,
        ]
      : []),
    {
      id: "toggle-terminal",
      sectionId: "panels",
      titleId: "quickPick.command.toggleTerminal",
      icon: "terminal",
      shortcut: shortcuts.toggleTerminal,
      keywords: ["terminal", "shell", "console", "terminal"],
      run: handlers.toggleTerminal,
    },
    ...(supportsEmbeddedBrowser
      ? [
          {
            id: "toggle-preview",
            sectionId: "panels",
            titleId: "quickPick.command.togglePreview",
            icon: "browser",
            keywords: [
              "preview",
              "browser",
              "web",
              "show",
              "hide",
              "preview",
              "browser",
              "web page",
              "show",
              "hide",
            ],
            run: handlers.togglePreview,
          } satisfies QuickPickCommand,
        ]
      : []),
    {
      id: "add-terminal-tab",
      sectionId: "panels",
      titleId: "quickPick.command.addTerminalTab",
      icon: "terminal",
      keywords: ["add", "terminal", "tab", "new terminal", "add terminal", "terminal tab"],
      run: handlers.openTerminalTab,
    },
    ...(supportsEmbeddedBrowser
      ? [
          {
            id: "add-browser-tab",
            sectionId: "panels",
            titleId: "quickPick.command.addBrowserTab",
            icon: "browser",
            keywords: ["add", "browser", "tab", "preview", "add browser", "browser tab"],
            run: handlers.openBrowserTab,
          } satisfies QuickPickCommand,
        ]
      : []),
    {
      id: "add-review-tab",
      sectionId: "panels",
      titleId: "quickPick.command.addReviewTab",
      icon: "diff",
      keywords: ["add", "review", "diff", "changes", "add review", "review tab", "changes"],
      run: handlers.openReviewTab,
    },
    {
      id: "settings",
      sectionId: "configure",
      titleId: "quickPick.command.settings",
      icon: "settings",
      keywords: ["settings", "preferences", "config", "settings"],
      run: handlers.openSettings,
    },
    {
      id: "switch-theme",
      sectionId: "configure",
      titleId:
        themeTarget === "dark"
          ? "quickPick.command.switchThemeToDark"
          : "quickPick.command.switchThemeToLight",
      icon: themeTarget === "dark" ? "themeDark" : "themeLight",
      keywords: ["theme", "dark", "light", "theme", "dark", "light"],
      run: handlers.switchTheme,
    },
    {
      id: "skills-settings",
      sectionId: "configure",
      titleId: "quickPick.command.skills",
      icon: "skills",
      keywords: ["skills", "skill", "config", "skills"],
      run: handlers.openSkillsSettings,
    },
    {
      id: "mcp-settings",
      sectionId: "configure",
      titleId: "quickPick.command.mcpServers",
      icon: "mcp",
      keywords: ["mcp", "server", "servers", "MCP", "server"],
      run: handlers.openMcpSettings,
    },
  ];

  if (SPARK_FEEDBACK_AVAILABLE) commands.push({
    id: "feedback",
    sectionId: "app",
    titleId: "quickPick.command.feedback",
    icon: "feedback",
    keywords: [
      "feedback",
      "issue",
      "support",
      "tickets",
      "report issue",
      "issue feedback",
      "feedback",
      "my feedback",
      "ticket",
    ],
    run: handlers.openFeedback,
  });

  if (SPARK_FEEDBACK_AVAILABLE && canOpenCommunity) {
    commands.push({
      id: "community",
      sectionId: "app",
      titleId: "quickPick.command.community",
      icon: "community",
      keywords: ["community", "users", "chat", "community", "community group"],
      run: handlers.openCommunity,
    });
  }

  if (handlers.reloadExtensions) {
    commands.push({
      id: "reload-extensions",
      sectionId: "app",
      titleId: "quickPick.command.reloadExtensions",
      icon: "reload",
      keywords: ["extension", "extensions", "reload", "plugin", "extensions", "reload", "Plugin"],
      run: handlers.reloadExtensions,
    });
  }

  if (handlers.openExtensionLogs) {
    commands.push({
      id: "open-extension-logs",
      sectionId: "app",
      titleId: "quickPick.command.openExtensionLogs",
      icon: "logs",
      keywords: ["extension", "extensions", "logs", "console", "plugin", "extensions", "logs", "Plugin"],
      run: handlers.openExtensionLogs,
    });
  }

  if (SPARK_PRODUCT_DOCS_AVAILABLE) {
    commands.push({
      id: "product-docs",
      sectionId: "app",
      titleId: "quickPick.command.productDocs",
      icon: "book",
      keywords: ["docs", "documentation", "product docs", "docs", "product docs"],
      run: handlers.openProductDocs,
    });
  }

  if (isLoggedIn && handlers.logout) {
    commands.push({
      id: "logout",
      sectionId: "app",
      titleId: "quickPick.command.logout",
      icon: "logout",
      keywords: ["disconnect", "logout", "sign out", "disconnect", "sign out"],
      run: handlers.logout,
    });
  } else if (!isLoggedIn && handlers.login) {
    commands.push({
      id: "login",
      sectionId: "app",
      titleId: "quickPick.command.login",
      icon: "login",
      // The command palette's account actions are expressed to the user as "Connect/Disconnect", and the search terms must be kept in sync.
      keywords: ["connect", "login", "sign in", "connect", "sign in"],
      run: handlers.login,
    });
  }

  return commands.filter(
    (command) =>
      (supportsTerminal ||
        (command.id !== "toggle-terminal" && command.id !== "add-terminal-tab")) &&
      (supportsReview || command.id !== "add-review-tab"),
  );
}
