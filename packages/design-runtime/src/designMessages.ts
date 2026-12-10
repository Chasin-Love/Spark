import type { DesignCssVariable, DesignTweakControl } from "./contract.js";

// Design-related pure computation: color parsing, CSS variables -> panel controls.

interface Rgb {
  red: number;
  green: number;
  blue: number;
}

/** Parses #rgb / #rgba / #rrggbb / #rrggbbaa and rgb() / rgba(); ignores opacity */
export function parseCssColor(value: string): Rgb | null {
  const normalized = value.trim().toLowerCase();
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/u.exec(normalized)?.[1];
  if (hex) {
    const full =
      hex.length <= 4
        ? hex
            .slice(0, 3)
            .split("")
            .map((digit) => digit + digit)
            .join("")
        : hex.slice(0, 6);
    return {
      red: Number.parseInt(full.slice(0, 2), 16),
      green: Number.parseInt(full.slice(2, 4), 16),
      blue: Number.parseInt(full.slice(4, 6), 16),
    };
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/u.exec(normalized);
  if (!rgb) return null;
  const [red, green, blue] = [rgb[1], rgb[2], rgb[3]].map(Number);
  if ([red, green, blue].some((channel) => channel === undefined || Number.isNaN(channel))) {
    return null;
  }
  return { red: red ?? 0, green: green ?? 0, blue: blue ?? 0 };
}

/** A color's opacity (0-1): the trailing part of #rgba / #rrggbbaa, rgba()'s fourth component; 1 when absent or unparseable */
function parseCssAlpha(value: string): number {
  const normalized = value.trim().toLowerCase();
  const hex = /^#([\da-f]{4}|[\da-f]{8})$/u.exec(normalized)?.[1];
  let alpha = 1;
  if (hex) {
    const digits = hex.length === 4 ? `${hex[3]}${hex[3]}` : hex.slice(6);
    alpha = Number.parseInt(digits, 16) / 255;
  } else {
    const raw = /^rgba?\(([^)]+)\)$/u
      .exec(normalized)?.[1]
      ?.split(/[\s,/]+/u)
      .filter(Boolean)[3];
    if (raw !== undefined) alpha = raw.endsWith("%") ? Number.parseFloat(raw) / 100 : Number(raw);
  }
  return Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
}

export function toHexColor(color: Rgb): string {
  return `#${[color.red, color.green, color.blue]
    .map((channel) =>
      Math.max(0, Math.min(255, Math.round(channel)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const NUMERIC_VALUE_RE = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em|%|vh|vw)?$/u;

/** Step size for a numeric box's up/down: rem / em / small unitless numbers step by decimals */
function numberStep(value: number, unit: string | undefined) {
  const magnitude = Math.abs(value);
  if (unit === "rem" || unit === "em") return 0.05;
  if (!unit && magnitude < 10) return magnitude < 2 ? 0.01 : 0.05;
  return 1;
}

/** Derives numeric / color controls from :root CSS variables; underivable values (font names, gradients, etc.) get no control. */
export function buildCssVariableTweakControls(
  variables: readonly DesignCssVariable[],
): DesignTweakControl[] {
  const controls: DesignTweakControl[] = [];
  for (const { name, value } of variables) {
    const color = parseCssColor(value);
    if (color) {
      // Translucent variables keep their alpha: the panel shows the original opacity, and a color-only edit writes back still translucent (!3450 CR-02)
      const alpha = Math.round(parseCssAlpha(value) * 100) / 100;
      const display =
        alpha < 1
          ? `rgba(${color.red}, ${color.green}, ${color.blue}, ${alpha})`
          : toHexColor(color);
      controls.push({ id: name, label: name, type: "color", value: display });
      continue;
    }
    const numeric = NUMERIC_VALUE_RE.exec(value.trim());
    if (!numeric?.[1]) continue;
    const number = Number(numeric[1]);
    const unit = numeric[2];
    controls.push({
      id: name,
      label: name,
      type: "number",
      value: number,
      step: numberStep(number, unit),
      ...(unit ? { unit } : {}),
    });
  }
  return controls;
}

/** Control value -> CSS variable value (numbers rounded to the step with their unit kept) */
export function formatTweakValue(control: DesignTweakControl, value: string | number): string {
  if (control.type === "color") return String(value);
  const decimals = String(control.step).split(".")[1]?.length ?? 0;
  return `${Number(Number(value).toFixed(decimals))}${control.unit ?? ""}`;
}
