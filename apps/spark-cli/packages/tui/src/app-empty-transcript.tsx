import React from "react";
import { palette } from "./app-model.js";
import { DEFAULT_PRODUCT_NAME, tuiProductName } from "./product-name.js";
import { ShimmerText, useShimmerFrame } from "./app-motion.js";

const h = React.createElement as (
  type: React.ElementType | string,
  props?: Record<string, unknown> | null,
  ...children: React.ReactNode[]
) => React.ReactElement;

export const SPARK_LOGO_LINES = [
  "███████╗██████╗  █████╗ ██████╗ ██╗  ██╗",
  "██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝",
  "███████╗██████╔╝███████║██████╔╝█████╔╝ ",
  "╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗ ",
  "███████║██║     ██║  ██║██║  ██║██║  ██╗",
  "╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝",
] as const;
/** Kept under the old export name so existing callers keep working; the art is the neutral default. */
export const FORGE_LOGO_LINES = SPARK_LOGO_LINES;
/** Default name keeps the banner art; any other configured name renders as plain text. */
export function productLogoLines(name: string = tuiProductName()): readonly string[] {
  return name === DEFAULT_PRODUCT_NAME ? SPARK_LOGO_LINES : [name];
}

const EMPTY_TRANSCRIPT_LOGO_MIN_HEIGHT = FORGE_LOGO_LINES.length;

export function EmptyTranscriptLogo({
  animated = false,
}: {
  animated?: boolean;
} = {}): React.ReactElement {
  if (animated) {
    return h(AnimatedEmptyTranscriptLogo);
  }
  return renderLogoContent({ animated: false });
}

function AnimatedEmptyTranscriptLogo(): React.ReactElement {
  const frameMs = useShimmerFrame(true);
  return renderLogoContent({ animated: true, frameMs });
}

function renderLogoContent(input: { animated: boolean; frameMs?: number }): React.ReactElement {
  return h(
    "box",
    {
      style: {
        alignItems: "center",
        flexDirection: "column",
        flexGrow: 1,
        justifyContent: "center",
        minHeight: EMPTY_TRANSCRIPT_LOGO_MIN_HEIGHT,
        width: "100%",
      },
    },
    ...productLogoLines().map((line, index) =>
      renderLogoText({
        animated: input.animated,
        baseColor: palette.accent,
        frameMs: input.frameMs,
        key: `product-logo-${index}`,
        text: line,
      }),
    ),
  );
}

function renderLogoText(input: {
  animated: boolean;
  baseColor: string;
  frameMs?: number;
  key: string;
  text: string;
}): React.ReactElement {
  if (!input.animated) {
    return h("text", { key: input.key, style: { fg: input.baseColor } }, input.text);
  }
  return h(ShimmerText, {
    animated: true,
    baseColor: input.baseColor,
    frameMs: input.frameMs,
    highlightColor: palette.text,
    key: input.key,
    text: input.text,
  });
}
