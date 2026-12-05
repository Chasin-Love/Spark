import { parseConversationShareRoute } from "./conversationSharePreviewClient.js";

export function resolveConversationShareCodeFromPath(pathname: string): string | null {
  return parseConversationShareRoute(pathname);
}

/**
 * both the Chinese site /cn/share and the English site /share are share routes.
 * only "does the share page handle this" is judged here; malformed shapes are left for code parsing to report invalid_contract.
 */
export function isConversationSharePath(pathname: string): boolean {
  return (
    pathname === "/cn/share" ||
    pathname.startsWith("/cn/share/") ||
    pathname === "/share" ||
    pathname.startsWith("/share/")
  );
}

const CONVERSATION_SHARE_MANAGE_PATH_RE = /^\/(cn\/)?share\/manage\/?$/u;

/** share management page `/share/manage` (English) and `/cn/share/manage` (Chinese); must match before share-code parsing. */
export function resolveConversationShareManageLocale(pathname: string): "zh-CN" | "en-US" | null {
  const match = CONVERSATION_SHARE_MANAGE_PATH_RE.exec(pathname);
  if (!match) return null;
  return match[1] ? "zh-CN" : "en-US";
}

export function conversationShareManagePath(locale: "zh-CN" | "en-US"): string {
  return locale === "zh-CN" ? "/cn/share/manage" : "/share/manage";
}
