import "@spark/shared/storage-key-migration";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { LucideProvider } from "lucide-react";
import "../../share-ui/src/styles.css";
import { DEFAULT_LUCIDE_STROKE_WIDTH } from "../../ui/src/components/icons/windowIcons.js";
import { applyTheme, type Theme } from "../../ui/src/useTheme.js";
import {
  ConversationShareLandingLoader,
  ConversationShareLandingStatus,
} from "../../web/src/share/ConversationShareLandingPage.js";
import {
  ConversationSharePreviewClient,
  resolveConversationShareRouteLocale,
} from "../../web/src/share/conversationSharePreviewClient.js";
import {
  conversationShareManagePath,
  isConversationSharePath,
  resolveConversationShareCodeFromPath,
  resolveConversationShareManageLocale,
} from "../../web/src/share/conversationShareRoute.js";
import {
  ConversationShareManageClient,
  ConversationShareManageLoader,
} from "../../web/src/share-manage/index.js";
import { resolveWebRemoteControlInitialTheme } from "../../web/src/web-remote-control/adapters/webRemoteControlThemeSeed.js";
import { createWebAuthService } from "../../web/src/auth/webAuthService.js";
import {
  WEB_ZAI_OAUTH_CONFIG,
  resolveWebAuthDevReturnTo,
} from "../../web/src/auth/webZaiOAuthConfig.js";
import { ShareCallbackPage } from "./ShareAuthPages.js";
import type { WebOAuthProviderId } from "../../web/src/auth/browserOAuthCredentialRepo.js";

const reactRoot = createRoot(document.getElementById("root")!);
// Problem: Share is a standalone entry that doesn't pass through the App's Root, so there was no LucideProvider,
// and icons without an explicit strokeWidth in shared components (thinking, tool summary, etc.) fell back to lucide's default 2, thicker than the App's 1.5.
// Fix: inject one default stroke width at the single render outlet; applies to the share page, management page and callback page alike.
const root = {
  render(node: ReactNode): void {
    reactRoot.render(
      <LucideProvider strokeWidth={DEFAULT_LUCIDE_STROKE_WIDTH}>{node}</LucideProvider>,
    );
  },
};
const webAuthService = createWebAuthService();

function resolveThemePreference(): Theme {
  const saved = localStorage.getItem("spark-theme");
  return resolveWebRemoteControlInitialTheme({ storedTheme: saved, defaultTheme: "zai-light" });
}

// Share is a standalone entry and skips the full Web bootstrap; the root theme class must be synced before render,
// or the page shell uses the default light tokens while MessageResponse picks github-dark per zai-dark,
// producing a light page wrapped around dark Markdown code blocks.
const INITIAL_THEME = resolveThemePreference();
applyTheme(INITIAL_THEME);

function isOAuthCallback(): boolean {
  return (
    window.location.pathname === "/cn/share/callback" ||
    window.location.pathname === "/share/callback"
  );
}

function renderCallback(): void {
  // Bug cause: after region login switched to same-page redirect, the callback carries the server-side flow state without app_return_to; the old code only parsed
  // the locally encoded state, and on failure "log in again" landed on the share-code-less /share error page. The return address lives only in pending,
  // so switch to the full Web entry's parsing, and it must be read before handleCallback takes pending out.
  const retryTarget = webAuthService.resolveCallbackReturnTo(window.location.href) ?? "/share";
  root.render(
    <ShareCallbackPage
      authService={webAuthService}
      onSuccess={({ appReturnTo }) => window.location.replace(appReturnTo ?? "/share")}
      onRetry={() => window.location.replace(retryTarget)}
    />,
  );
}

const endpointOrigin =
  import.meta.env.VITE_ZCODE_BASE_URL?.trim().replace(/\/+$/u, "") || window.location.origin;
const mockMode =
  import.meta.env.DEV && import.meta.env.VITE_CONVERSATION_SHARE_PREVIEW_MOCK === "true";
const getMockToken = () =>
  mockMode && window.sessionStorage.getItem("spark:share:mock-auth") === "owner"
    ? "mock-owner-token"
    : null;
const getAccessToken = () => getMockToken() ?? webAuthService.getSparkJwtToken();

// Bug cause: the login button judged failure by the returned promise and cancelled before redirect via signal; the old code passed no signal and returned no promise,
// so after cancel the page still jumped to the authorization site, and on init failure it sat in the waiting state forever.
function startLogin(provider: WebOAuthProviderId, signal?: AbortSignal): Promise<void> | void {
  if (mockMode) {
    window.sessionStorage.setItem("spark:share:mock-auth", "owner");
    window.location.reload();
    return;
  }
  return webAuthService.startLogin({
    signal,
    provider,
    appReturnTo: window.location.href,
    redirectUri: WEB_ZAI_OAUTH_CONFIG.shareRedirectUri,
    devReturnTo: resolveWebAuthDevReturnTo(WEB_ZAI_OAUTH_CONFIG, "share"),
  });
}

function logout(): void {
  if (mockMode) window.sessionStorage.removeItem("spark:share:mock-auth");
  void webAuthService.logout();
}

async function renderManage(locale: "zh-CN" | "en-US"): Promise<void> {
  document.documentElement.lang = locale;
  document.title = locale === "zh-CN" ? "My shares · Spark" : "My shares · Spark";
  const client = mockMode
    ? new (
        await import("../../web/src/share-manage/mockConversationShareManageClient.js")
      ).MockConversationShareManageClient()
    : new ConversationShareManageClient({ baseUrl: `${endpointOrigin}/api/v1` });
  root.render(
    <ConversationShareManageLoader
      client={client}
      getAccessToken={getAccessToken}
      onLogin={startLogin}
      onLogout={logout}
      locale={locale}
      theme={INITIAL_THEME}
    />,
  );
}

async function renderShare(): Promise<void> {
  const locale = resolveConversationShareRouteLocale(window.location.pathname);
  document.documentElement.lang = locale;
  document.title = locale === "zh-CN" ? "Spark Conversation Share" : "Spark Conversation Share";

  const shareCode = resolveConversationShareCodeFromPath(window.location.pathname);
  if (!shareCode) {
    root.render(
      <ConversationShareLandingStatus
        state={{ kind: "error", error: "invalid_contract" }}
        locale={locale}
      />,
    );
    return;
  }

  const client = mockMode
    ? new (
        await import("../../web/src/share/mockConversationSharePreviewClient.js")
      ).MockConversationSharePreviewClient()
    : new ConversationSharePreviewClient({ baseUrl: `${endpointOrigin}/api/v1` });
  root.render(
    <ConversationShareLandingLoader
      shareCode={shareCode}
      client={client}
      getAccessToken={getAccessToken}
      onLogin={startLogin}
      onLogout={() => {
        logout();
        window.location.reload();
      }}
      locale={locale}
      theme={INITIAL_THEME}
      manageHref={conversationShareManagePath(locale)}
    />,
  );
}

async function main(): Promise<void> {
  if (isOAuthCallback()) {
    renderCallback();
    return;
  }
  // The management page must match before share-code parsing, or /share/manage is treated as the share code "manage" and requested as a preview.
  const manageLocale = resolveConversationShareManageLocale(window.location.pathname);
  if (manageLocale) {
    await renderManage(manageLocale);
    return;
  }
  if (isConversationSharePath(window.location.pathname)) {
    await renderShare();
    return;
  }
  root.render(
    <ConversationShareLandingStatus state={{ kind: "error", error: "invalid_contract" }} />,
  );
}

void main();
