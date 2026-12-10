import type { OpenAiCompatApi, SparkAliasApi } from "./aliasApi.js";

export const OPENAI_SET_GLOBALS_EVENT = "openai:set_globals";

/** Everything forwards to the same `window.forge` instance; when globals change, alias.ts dispatches `openai:set_globals` (detail.globals shares the source with this object). */
export function createOpenAiCompatApi(api: SparkAliasApi): OpenAiCompatApi {
  return {
    get toolInput() {
      return api.toolInput;
    },
    get toolOutput() {
      return api.toolOutput;
    },
    get toolResponseMetadata() {
      return api.toolResponseMetadata;
    },
    get widgetState() {
      return api.widgetState;
    },
    get theme() {
      return api.theme;
    },
    get locale() {
      return api.locale;
    },
    get displayMode() {
      return api.displayMode;
    },
    get maxHeight() {
      return api.maxHeight;
    },
    get safeArea() {
      return api.safeArea;
    },
    get userAgent() {
      return api.userAgent;
    },
    setWidgetState: (state) => api.setWidgetState(state),
    callTool: (name, args) => api.callTool(name, args),
    sendFollowUpMessage: (input) => api.sendFollowUpMessage({ prompt: input.prompt }),
    requestDisplayMode: (input) => api.requestDisplayMode(input),
    openExternal: (input) => api.openExternal(input),
    notifyIntrinsicHeight: (height) => api.notifyIntrinsicHeight(height),
  };
}

/** The detail of `openai:set_globals`: in compat-interface format, carrying only this moment's readable globals snapshot. */
export function readOpenAiGlobals(api: OpenAiCompatApi): Record<string, unknown> {
  return {
    toolInput: api.toolInput,
    toolOutput: api.toolOutput,
    toolResponseMetadata: api.toolResponseMetadata,
    widgetState: api.widgetState,
    theme: api.theme,
    locale: api.locale,
    displayMode: api.displayMode,
    maxHeight: api.maxHeight,
    safeArea: api.safeArea,
    userAgent: api.userAgent,
  };
}
