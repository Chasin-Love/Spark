declare module "*.css";
declare module "@spark/ui/styles.css";
// core-js ships no type declarations; polyfills.ts only side-effect imports.
declare module "core-js/stable/*";

interface ImportMetaEnv {
// this file hand-declares the Vite env shape; the builtin BASE_URL must be added explicitly too,
// otherwise phone remote control cannot pass typecheck when distinguishing /remote from /remote/v3 by build base.
  readonly BASE_URL: string;
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly VITE_DEV_ORIGIN?: string;
  readonly VITE_CONVERSATION_SHARE_PREVIEW_MOCK?: string;
  readonly VITE_WEB_REMOTE_ALLOW_DEV_RETURN_TO?: string;
// in multi-version OSS publishing the asset base carries a version directory; page routing is given explicitly by this variable.
  readonly VITE_WEB_REMOTE_CONTROL_ROUTE_PATH?: string;
  readonly VITE_ZCODE_BASE_URL?: string;
  readonly VITE_ZCODE_ENDPOINT_ORIGIN?: string;
  readonly VITE_ZCODE_WEB_REMOTE_CONTROL_RELAY_WS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
