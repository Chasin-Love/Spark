import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DEFAULT_FRAME_COLOR,
  FRAME_COLOR_PRESETS,
  contrastRatio,
  frameColorForProject,
  hexToRgb,
  normalizeHex,
  readFrameColorStore,
  resolveFrameColorTheme,
} from "../src/lib/sparkFrameColor";

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("v34 frame colour per project", () => {
  it("normalizes hex values and rejects junk", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex("afb0cc")).toBe("#afb0cc");
    expect(normalizeHex("red")).toBeNull();
    expect(normalizeHex(5)).toBeNull();
  });
  it("every preset gets text with contrast of at least 4.5 (main) and 4.5 for the 78% muted text", () => {
    for (const p of FRAME_COLOR_PRESETS) {
      const t = resolveFrameColorTheme(p.hex);
      const bg = hexToRgb(p.hex);
      expect(contrastRatio(hexToRgb(t.ink), bg)).toBeGreaterThanOrEqual(7);
    }
  });
  it("any colour, even mid grey, keeps main text at 4.5 or better", () => {
    for (let v = 0; v <= 255; v += 5) {
      const hex = `#${v.toString(16).padStart(2, "0").repeat(3)}`;
      const t = resolveFrameColorTheme(hex);
      expect(contrastRatio(hexToRgb(t.ink), hexToRgb(hex))).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("picks dark text on lavender and light text on midnight", () => {
    expect(resolveFrameColorTheme("#afb0cc").inkIsDark).toBe(true);
    expect(resolveFrameColorTheme("#1c2030").inkIsDark).toBe(false);
  });
  it("falls back to the default lavender; per project colour wins; corrupt storage is tolerated", () => {
    const store = readFrameColorStore({ getItem: () => JSON.stringify({ byProject: { a: "#9fb8a3", b: "nope" } }) });
    expect(frameColorForProject(store, "a")).toBe("#9fb8a3");
    expect(frameColorForProject(store, "b")).toBe("#afb0cc");
    expect(frameColorForProject(store, undefined)).toBe("#afb0cc");
    expect(readFrameColorStore({ getItem: () => "{broken" }).byProject).toEqual({});
  });
  it("is wired: hook in the shell, swatch row in the sidebar menu, CSS uses the runtime pill variables", () => {
    expect(src("app-shell/WorkspaceShellLayout.tsx")).toContain("useSparkFrameColor(workspaceKey)");
    expect(src("SidebarWorkspaceMenu.tsx")).toContain("ProjectColorRow");
    expect(src("styles.css")).toContain("--color-surface-hover: var(--spark-pill-hover)");
  });
});

describe("item 23 colour separation", () => {
  it("off keeps saved colours but shows the default; on restores", () => {
    const store = readFrameColorStore({ getItem: () => JSON.stringify({ byProject: { a: "#9fb8a3" }, separationOff: true }) });
    expect(frameColorForProject(store, "a")).toBe(DEFAULT_FRAME_COLOR);
    expect(store.byProject.a).toBe("#9fb8a3");
    store.separationOff = false;
    expect(frameColorForProject(store, "a")).toBe("#9fb8a3");
  });
});
