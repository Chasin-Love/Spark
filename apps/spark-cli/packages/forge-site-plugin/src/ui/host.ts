import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import {
  DELETE_SITE_TOOL,
  RENAME_SITE_TOOL,
  SET_SITE_BADGE_TOOL,
  type SitesError,
  type SitesResult,
} from "../contract.ts";

/** Page navigation state, handed to the host to keep in memory through the Spark extension `ui/set-widget-state`, restored after switching sessions. */
export type Route =
  | { page: "list" }
  | { page: "usage" }
  | { page: "site"; siteId: string; tab?: SiteTab }
  | { page: "deployment"; siteId: string; deploymentId: string };

/** The tab of the site page; the overview writes no tab. */
export type SiteTab = "deployments" | "analytics";

const WIDGET_STATE_KEY = "forge/widgetState";
const SET_WIDGET_STATE = "ui/set-widget-state";
const ID = /^[1-9][0-9]{0,19}$/;

export interface SitesHost {
  context(): McpUiHostContext | undefined;
  initialRoute(): Route;
  saveRoute(route: Route): void;
  read<T>(uri: string): Promise<SitesResult<T>>;
  renameSite(siteId: string, name: string): Promise<SitesResult>;
  setBadgeHidden(siteId: string, hidden: boolean): Promise<SitesResult>;
  deleteSite(siteId: string): Promise<SitesResult>;
  openLink(url: string): void;
  copy(text: string): Promise<boolean>;
}

export async function connectHost(
  onContextChange: () => void,
): Promise<SitesHost> {
  const app = new App(
    { name: "forge-site", version: "1" },
    {},
    { autoResize: false },
  );
  app.onhostcontextchanged = () => {
    applyContext(app.getHostContext());
    onContextChange();
  };
  await app.connect();
  applyContext(app.getHostContext());

  const call = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<SitesResult> => {
    try {
      const result = await app.callServerTool({ name, arguments: args });
      const structured = result.structuredContent;
      if (isResult(structured)) return structured;
      // When the host rejects (the user clicked reject in the approval) or the tool throws, there is no structuredContent.
      return { error: { reason: "bad_response" } };
    } catch {
      return { error: { reason: "bad_response" } };
    }
  };

  return {
    context: () => app.getHostContext(),
    initialRoute: () => parseRoute(app.getHostContext()?.[WIDGET_STATE_KEY]),
    saveRoute(route) {
      void app
        .request(
          { method: SET_WIDGET_STATE, params: { widgetState: route } },
          z.looseObject({}),
        )
        .catch(() => {
          /* An old host does not recognize this extension method: it just goes back to the list after reopening. */
        });
    },
    async read<T>(uri: string): Promise<SitesResult<T>> {
      try {
        const result = await app.readServerResource({ uri });
        const content = result.contents[0];
        const parsed: unknown =
          content && "text" in content ? JSON.parse(content.text) : undefined;
        if (isResult(parsed)) return parsed as SitesResult<T>;
      } catch {
        /* Below it is handled uniformly as a network error, and the next polling round retries. */
      }
      return { error: { reason: "network" } satisfies SitesError };
    },
    renameSite: (siteId, name) => call(RENAME_SITE_TOOL, { siteId, name }),
    setBadgeHidden: (siteId, hidden) =>
      call(SET_SITE_BADGE_TOOL, { siteId, hidden }),
    deleteSite: (siteId) => call(DELETE_SITE_TOOL, { siteId }),
    openLink(url) {
      void app.openLink({ url }).catch(() => {});
    },
    copy: copyText,
  };
}

function applyContext(context: McpUiHostContext | undefined): void {
  if (!context) return;
  if (context.theme) applyDocumentTheme(context.theme);
  if (context.styles?.variables)
    applyHostStyleVariables(context.styles.variables);
  if (context.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts);
}

export function parseRoute(value: unknown): Route {
  if (typeof value !== "object" || value === null) return { page: "list" };
  const state = value as Record<string, unknown>;
  const siteId =
    typeof state.siteId === "string" && ID.test(state.siteId)
      ? state.siteId
      : "";
  const deploymentId =
    typeof state.deploymentId === "string" && ID.test(state.deploymentId)
      ? state.deploymentId
      : "";
  if (state.page === "usage") return { page: "usage" };
  if (state.page === "site" && siteId)
    return state.tab === "deployments" || state.tab === "analytics"
      ? { page: "site", siteId, tab: state.tab }
      : { page: "site", siteId };
  if (state.page === "deployment" && siteId && deploymentId)
    return { page: "deployment", siteId, deploymentId };
  return { page: "list" };
}

function isResult(value: unknown): value is SitesResult {
  return (
    typeof value === "object" &&
    value !== null &&
    ("data" in value || ("error" in value && typeof value.error === "object"))
  );
}

/** The panel resource declares clipboardWrite, and the host adds allow="clipboard-write" to the iframe; an old host falls back to execCommand. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  }
}
