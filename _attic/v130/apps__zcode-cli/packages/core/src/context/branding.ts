// Neutral product-name + logo slot (private copy).
// Name comes from AGENT_PRODUCT_NAME (default "Spark"). Logo comes from AGENT_PRODUCT_LOGO_DIR
// holding logo.svg and logo-<size>.png (light: logo-light-<size>.png). With no dir set, the bundled Spark logo v12 is used.
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_PRODUCT_NAME = "Spark";
export const PRODUCT_LOGO_PNG_SIZES = [16, 32, 48, 64, 128, 256, 512, 1024] as const;
/** Bundled Spark logo v12 (private use only, third-party art). Used when no logo dir is set. */
// In a CommonJS bundle esbuild turns import.meta into an empty object, so import.meta.url is undefined.
// Never let that crash start-up: fall back to __dirname, and if neither exists use a path that is absent
// (text-only branding with the name only).
function locateBundledLogoDir(): string {
  try {
    const url = (import.meta as { url?: string } | undefined)?.url;
    const here =
      typeof url === "string"
        ? dirname(fileURLToPath(url))
        : typeof __dirname === "string"
          ? __dirname
          : undefined;
    if (here) return join(here, "..", "..", "assets", "spark-logo");
  } catch {
    // fall through
  }
  return join(process.cwd(), "__no-bundled-logo__");
}
export const BUNDLED_LOGO_DIR = locateBundledLogoDir();
const MAX_NAME_LENGTH = 40;

export interface ProductLogo {
  svg?: string;
  png: Partial<Record<number, string>>;
  /** Light-theme variants (logo-light-<size>.png), when present. */
  pngLight?: Partial<Record<number, string>>;
}
export interface ProductBranding {
  name: string;
  /** Undefined means text-only: render `name`. */
  logo?: ProductLogo;
}

/** One line, no control characters, bounded: the name goes into model-visible prompts. */
export function sanitizeProductName(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME_LENGTH)
    .trim();
  return cleaned || DEFAULT_PRODUCT_NAME;
}

export function resolveProductBranding(
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = existsSync,
): ProductBranding {
  const name = sanitizeProductName(env.AGENT_PRODUCT_NAME);
  const dir = env.AGENT_PRODUCT_LOGO_DIR?.trim() || BUNDLED_LOGO_DIR;
  const svgPath = join(dir, "logo.svg");
  const svg = exists(svgPath) ? svgPath : undefined;
  const png: Partial<Record<number, string>> = {};
  for (const size of PRODUCT_LOGO_PNG_SIZES) {
    const p = join(dir, `logo-${size}.png`);
    if (exists(p)) png[size] = p;
  }
  const pngLight: Partial<Record<number, string>> = {};
  for (const size of PRODUCT_LOGO_PNG_SIZES) {
    const p = join(dir, `logo-light-${size}.png`);
    if (exists(p)) pngLight[size] = p;
  }
  if (!svg && Object.keys(png).length === 0) return { name };
  return {
    name,
    logo: { ...(svg ? { svg } : {}), png, ...(Object.keys(pngLight).length ? { pngLight } : {}) },
  };
}

export function productName(env: Record<string, string | undefined> = process.env): string {
  return sanitizeProductName(env.AGENT_PRODUCT_NAME);
}

// Model-visible sentences that used to hard-code the vendor name.
export const desktopContextNoLongerApplies = (name: string = productName()): string =>
  `The ${name} Desktop Context above no longer applies: this session is not shown in ${name} Desktop.`;
export const sessionContextAttachNote = (name: string = productName()): string =>
  `${name} attached this context automatically; it isn't part of the user's message. It describes the user's own account and workspace, so they don't need it reported back.`;
export const connectivityProbeSystem = (name: string = productName()): string =>
  `You are ${name} connectivity probe.`;
export const previousRuntimeExitReason = (name: string = productName()): string =>
  `the ${name} runtime process exited before it finished`;
export const previousRuntimeExitHeadline = (name: string = productName()): string =>
  `The previous ${name} runtime process for this workspace exited unexpectedly (for example, because the system ran out of memory).`;
