import type { TaskChatMessage as ChatMessage } from "@/lib/taskChatMessageTypes.js";
import { shouldExposeE2EStoreBridge } from "@/lib/e2eStoreBridge.js";
import type { IBotsService, ISparkAgentService, ISparkTaskService } from "@spark/services";
import type { TaskListE2EActions } from "@/lib/taskListE2EActions.js";
import { useEffect } from "react";
import type { Locale } from "@spark/shared";

// The type declaration of import.meta.env injected by Vite
declare global {
  interface ImportMeta {
    env: { PROD: boolean; DEV: boolean; [key: string]: unknown };
  }
}

/**
 * The set of operations E2E tests can call through window.__testActions.
 * Registered only in non-production environments, to avoid leaking into production.
 */
export interface TestActions extends TaskListE2EActions {
  /** Controlled E2E input goes through the real Host Bot service and CLI admission, without faking the queue projection. */
  sendBotMessage: IBotsService["handleInboundMessage"];
  /** Controlled material fixtures go through the real task service, upload and CLI queue, without injecting UI rows. */
  submitBotGroupInput: NonNullable<ISparkTaskService["submitBotGroupInput"]>;
  /** Get the current theme */
  getTheme: () => string;
  /** Set the theme */
  setTheme: (theme: "light" | "dark" | "zai-light" | "zai-dark" | "system") => void;
  /** Get the current language, for cross-language display E2E only */
  getLocale: () => Locale;
  /** Set the current language, for cross-language display E2E only */
  setLocale: (locale: Locale) => void;
  /** Inject mock messages for chat display */
  setChatMessages: (messages: ChatMessage[]) => void;
  /** Get the current mock message count */
  getChatMessageCount: () => number;
  /** E2E pulls the plugin overview through the real sparkAgentService */
  getPluginsOverview: ISparkAgentService["getPluginsOverview"];
  /** E2E adds a marketplace through the real sparkAgentService */
  addPluginMarketplace: ISparkAgentService["addPluginMarketplace"];
  /** E2E refreshes a marketplace through the real sparkAgentService */
  updatePluginMarketplace: ISparkAgentService["updatePluginMarketplace"];
  /** E2E installs a marketplace plugin through the real sparkAgentService */
  installPlugin: ISparkAgentService["installPlugin"];
  /** E2E triggers plugin discover through the real sparkAgentService */
  listPlugins: ISparkAgentService["listPlugins"];
  /** E2E queries the Workspace/Session Plugin catalog through the real sparkAgentService */
  getPluginReferenceCatalog: ISparkAgentService["getPluginReferenceCatalog"];
}

declare global {
  interface Window {
    __testActions?: TestActions;
  }
}

/**
 * Register test actions on window.__testActions.
 * Registration is skipped only when import.meta.env.PROD is true (Vite environment).
 */
export function useTestActions(actions: TestActions) {
  useEffect(() => {
    // The E2E production renderer also needs the service entry; it can be turned on only by a dedicated bridge switch, to avoid leaking in ordinary production builds.
    if (import.meta.env.PROD && !shouldExposeE2EStoreBridge()) return;
    window.__testActions = actions;
    return () => {
      actions.releaseTaskMembershipRefreshHold();
      delete window.__testActions;
    };
  }, [actions]);
}
