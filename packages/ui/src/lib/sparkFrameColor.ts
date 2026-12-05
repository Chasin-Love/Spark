// v34: frame colour per project, with automatically readable text. Own code (idea only from Zen's theme picker).
export const DEFAULT_FRAME_COLOR = "#afb0cc";

export const FRAME_COLOR_PRESETS: ReadonlyArray<{ id: string; name: string; hex: string }> = [
  { id: "lavender", name: "Lavender", hex: "#afb0cc" },
  { id: "sage", name: "Sage", hex: "#9fb8a3" },
  { id: "peach", name: "Peach", hex: "#e8b49a" },
  { id: "sky", name: "Sky", hex: "#8fb4e0" },
  { id: "rose", name: "Rose", hex: "#e09ab4" },
  { id: "slate", name: "Slate", hex: "#4a506a" },
  { id: "plum", name: "Plum", hex: "#5b3a6b" },
  { id: "midnight", name: "Midnight", hex: "#1c2030" },
];

const DARK_INK: Rgb = [0x1b, 0x1b, 0x2a];
const LIGHT_INK: Rgb = [0xf5, 0xf5, 0xfa];
type Rgb = [number, number, number];

export function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return `#${h}`;
}

export function hexToRgb(hex: string): Rgb {
  const h = normalizeHex(hex) ?? DEFAULT_FRAME_COLOR;
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

export function relativeLuminance([r, g, b]: Rgb): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function mixRgb(fg: Rgb, bg: Rgb, t: number): Rgb {
  return [0, 1, 2].map((i) => fg[i] * t + bg[i] * (1 - t)) as Rgb;
}

export interface FrameColorTheme {
  frame: string;
  ink: string;
  inkIsDark: boolean;
  pillHover: string;
  pillActive: string;
  pillSurface: string;
}

/** Picks dark or light text, whichever has the higher contrast on the frame colour, and matching pills. */
export function resolveFrameColorTheme(hex: string | null | undefined): FrameColorTheme {
  const frame = normalizeHex(hex) ?? DEFAULT_FRAME_COLOR;
  const bg = hexToRgb(frame);
  let inkIsDark = contrastRatio(DARK_INK, bg) >= contrastRatio(LIGHT_INK, bg);
  let ink = inkIsDark ? DARK_INK : LIGHT_INK;
  // Mid tones: the soft inks fall below 4.5, so use pure black or white, whichever is better.
  if (contrastRatio(ink, bg) < 4.5) {
    inkIsDark = contrastRatio([0, 0, 0], bg) >= contrastRatio([255, 255, 255], bg);
    ink = inkIsDark ? [0, 0, 0] : [255, 255, 255];
  }
  const pillBase: Rgb = inkIsDark ? [255, 255, 255] : [0, 0, 0];
  const a = inkIsDark ? [0.5, 0.85, 0.35] : [0.22, 0.38, 0.14];
  const css = (alpha: number) => `rgba(${pillBase.join(", ")}, ${alpha})`;
  return {
    frame,
    ink: rgbToHex(ink),
    inkIsDark,
    pillHover: css(a[0]),
    pillActive: css(a[1]),
    pillSurface: css(a[2]),
  };
}

const STORAGE_KEY = "spark:frame-colors:v1";
const CHANGE_EVENT = "spark:frame-colors-changed";

interface FrameColorStore {
  /** Colour used for projects with no colour of their own. */
  fallback?: string;
  byProject: Record<string, string>;
  /** v114 (item 23): true = every project shows the default colour; the saved colours are kept, not deleted. */
  separationOff?: boolean;
}

export function readFrameColorStore(storage: Pick<Storage, "getItem"> | undefined): FrameColorStore {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    const byProject: Record<string, string> = {};
    let fallback: string | undefined;
    if (parsed && typeof parsed === "object") {
      const p = parsed as { fallback?: unknown; byProject?: unknown };
      fallback = normalizeHex(p.fallback) ?? undefined;
      if (p.byProject && typeof p.byProject === "object") {
        for (const [k, v] of Object.entries(p.byProject as Record<string, unknown>)) {
          const hex = normalizeHex(v);
          if (hex) byProject[k] = hex;
        }
      }
    }
    const separationOff = Boolean((parsed as { separationOff?: unknown } | null)?.separationOff === true);
    return { fallback, byProject, separationOff };
  } catch {
    return { byProject: {} };
  }
}

export function frameColorForProject(store: FrameColorStore, projectKey: string | undefined): string {
  if (store.separationOff) return store.fallback ?? DEFAULT_FRAME_COLOR;
  return (projectKey ? store.byProject[projectKey] : undefined) ?? store.fallback ?? DEFAULT_FRAME_COLOR;
}

let memoryFallback: FrameColorStore | null = null;

/** Sets or clears (hex = null) the colour of one project. */
export function setProjectFrameColor(projectKey: string, hex: string | null): void {
  if (typeof window === "undefined") return;
  const store = memoryFallback ?? readFrameColorStore(window.localStorage);
  const normalized = normalizeHex(hex);
  if (normalized) store.byProject[projectKey] = normalized;
  else delete store.byProject[projectKey];
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    memoryFallback = null;
  } catch {
    // v54: storage full or blocked: keep the store in memory so the colour really lasts until restart.
    memoryFallback = store;
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

function writeStore(store: FrameColorStore): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    memoryFallback = null;
  } catch {
    memoryFallback = store;
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
}

/** Item 23: turns colour separation on or off for all projects. Off keeps every saved colour; on brings them back. */
export function setFrameColorSeparation(on: boolean): void {
  if (typeof window === "undefined") return;
  const store = memoryFallback ?? readFrameColorStore(window.localStorage);
  store.separationOff = !on;
  writeStore(store);
}

export function readFrameColorSeparation(): boolean {
  if (typeof window === "undefined") return true;
  return !(memoryFallback ?? readFrameColorStore(window.localStorage)).separationOff;
}

export function readProjectFrameColor(projectKey: string | undefined): string {
  if (typeof window === "undefined") return DEFAULT_FRAME_COLOR;
  return frameColorForProject(memoryFallback ?? readFrameColorStore(window.localStorage), projectKey);
}

export function subscribeFrameColors(listener: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

export function applyFrameColorTheme(root: HTMLElement, theme: FrameColorTheme): void {
  root.style.setProperty("--spark-frame-color", theme.frame);
  root.style.setProperty("--spark-sidebar-ink", theme.ink);
  root.style.setProperty("--spark-pill-hover", theme.pillHover);
  root.style.setProperty("--spark-pill-active", theme.pillActive);
  root.style.setProperty("--spark-pill-surface", theme.pillSurface);
}
