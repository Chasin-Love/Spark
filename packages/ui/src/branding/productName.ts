// The product name shown in the UI. It is a slot: the default is neutral and a
// builder can set VITE_PRODUCT_NAME. Pure functions, no imports.

export const DEFAULT_PRODUCT_NAME = "Spark";
const MAX_NAME_LENGTH = 40;

export function resolveProductName(env: Record<string, string | undefined>): string {
  const raw = env.VITE_PRODUCT_NAME;
  if (typeof raw !== "string") return DEFAULT_PRODUCT_NAME;
  const oneLine = raw.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim();
  return oneLine || DEFAULT_PRODUCT_NAME;
}

/** Replace the literal brand word in message VALUES (keys and URLs stay as they are). */
export function applyProductName(
  messages: Record<string, string>,
  name: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(messages)) {
    out[key] = typeof value === "string" ? value.replace(/\bZCode(?![A-Za-z0-9])/g, () => name) : value;
  }
  return out;
}

export const PRODUCT_NAME = resolveProductName(
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}) as Record<
    string,
    string | undefined
  >,
);
