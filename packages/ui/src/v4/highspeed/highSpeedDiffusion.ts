export const HIGHSPEED_DIFFUSION_DURATION_MS = 1_400;
const HIGHSPEED_DIFFUSION_FINISH_START_PROGRESS = 0.84;
export const HIGHSPEED_MODEL_SWITCH_START_PROGRESS = 0.8;

interface HighSpeedDiffusionDistanceInput {
  height: number;
  width: number;
  x: number;
  y: number;
}

const clampUnit = (value: number): number => Math.max(0, Math.min(1, value));

/**
 * Parse the hex (3/4/6/8 digits) of an sRGB color or the `rgb()`/`rgba()` serialization, ignoring opacity;
 * other color functions return null, to avoid misreading the components of `oklch()` and the like as RGB channels.
 */
export function parseHighSpeedCanvasColor(value: string): readonly [number, number, number] | null {
  const normalized = value.trim().toLowerCase();
  const hex = normalized.match(/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/)?.[1];
  if (hex) {
    const digits = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
    const channel = (offset: number) => Number.parseInt(digits.slice(offset, offset + 2), 16);
    return [channel(0), channel(2), channel(4)];
  }

  const rgb = normalized.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/**
 * Hand the CSS color token to the Canvas to normalize and then parse into RGB; when the token is missing or the Canvas cannot parse it, a fallback color is returned.
 *
 * Root cause of the bug: the production build compresses colors with Lightning CSS (such as `#ffffff` -> `#fff`, and it may also rewrite to a color name),
 * the old hand-written parser recognized only 6-digit hex and on failure fell back to the dark fallback color, so the spread mosaic of a light theme was displayed dark.
 * Regression constraint: for a value the Canvas cannot parse (such as `var()`, which CSS.supports accepts) it silently ignores the assignment and keeps the old
 * fillStyle, so a single read after one assignment cannot be used to judge; here it is assigned once each on top of two different sentinel colors, and only when the two reads
 * agree has the assignment been accepted, otherwise the default black or the previous token's color would be taken as this result.
 */
export function resolveHighSpeedCanvasColor(
  context: Pick<CanvasRenderingContext2D, "fillStyle">,
  value: string,
  fallback: readonly [number, number, number],
): readonly [number, number, number] {
  const specified = value.trim();
  if (!specified) return fallback;

  context.fillStyle = "#000000";
  context.fillStyle = specified;
  const overBlack = context.fillStyle;
  context.fillStyle = "#ffffff";
  context.fillStyle = specified;
  const overWhite = context.fillStyle;
  if (typeof overBlack !== "string" || overBlack !== overWhite) return fallback;
  return parseHighSpeedCanvasColor(overBlack) ?? fallback;
}

export function resolveHighSpeedDiffusionProgress(elapsedMs: number): number {
  return clampUnit(elapsedMs / HIGHSPEED_DIFFUSION_DURATION_MS);
}

export function shouldCompleteHighSpeedDiffusion(progress: number): boolean {
  return progress >= HIGHSPEED_DIFFUSION_FINISH_START_PROGRESS;
}

export function shouldStartHighSpeedModelSwitch(progress: number): boolean {
  return progress >= HIGHSPEED_MODEL_SWITCH_START_PROGRESS;
}

export function resolveHighSpeedDiffusionDistance({
  height,
  width,
  x,
  y,
}: HighSpeedDiffusionDistanceInput): number {
  const radiusX = Math.max(width / 2, 1);
  const radiusY = Math.max(height / 2, 1);
  const dx = Math.abs((x - width / 2) / radiusX);
  const dy = Math.abs((y - height / 2) / radiusY);

  // A fourth-power superellipse makes the four-direction advance of a long Composer closer to the thick pixel wave in the reference, rather than a sharp ring.
  return Math.pow(dx ** 4 + dy ** 4, 0.25);
}
