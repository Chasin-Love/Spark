// Neutral product-name slot for the TUI (private copy). Same rule as core/context/branding.ts:
// name from AGENT_PRODUCT_NAME, default "Spark", one line, bounded. Text-only until a logo exists.
export const DEFAULT_PRODUCT_NAME = "Spark";
export function tuiProductName(env: Record<string, string | undefined> = process.env): string {
  const cleaned = (env.AGENT_PRODUCT_NAME ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || DEFAULT_PRODUCT_NAME;
}
