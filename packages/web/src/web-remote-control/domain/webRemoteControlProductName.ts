// Fix #20 (R489): the phone page shows a configurable product name instead of a hardcoded vendor brand.
// Set VITE_PRODUCT_NAME at build time; the neutral default is "Spark".
// Same pattern the other web/ui files use (ImportMeta & {...}); a bare cast to a plain object type is TS2352.
const raw = (import.meta as ImportMeta & { env?: { readonly VITE_PRODUCT_NAME?: string } }).env
  ?.VITE_PRODUCT_NAME;
export const WEB_REMOTE_CONTROL_PRODUCT_NAME: string =
  (raw ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 40) || "Spark";
